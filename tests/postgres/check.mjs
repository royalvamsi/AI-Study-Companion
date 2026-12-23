import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import fs from "node:fs";
import assert from "node:assert/strict";
const db = new PGlite({ extensions: { vector } });
try {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
create schema auth; create schema storage;
create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql as $$select current_setting('test.uid',true)::uuid$$;
create function auth.role() returns text language sql as $$select current_user::text$$;
grant usage on schema auth to authenticated,anon,service_role;
create table storage.objects(name text,bucket_id text);
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);`);
  for (const name of fs.readdirSync("supabase/migrations").sort()) {
    console.log(name);
    await db.exec(fs.readFileSync("supabase/migrations/" + name, "utf8"));
  }
  const scalar = async (sql, params = []) => Object.values((await db.query(sql, params)).rows[0])[0];
  const add = async (table, columns, values) =>
    scalar(
      "insert into public." +
        table +
        "(" +
        columns +
        ") values(" +
        values.map((_, i) => "$" + (i + 1)).join(",") +
        ") returning id",
      values,
    );
  const uid = await scalar(
    "insert into auth.users values(gen_random_uuid(),'a@example.com','{}') returning id",
  );
  const other = await scalar(
    "insert into auth.users values(gen_random_uuid(),'b@example.com','{}') returning id",
  );
  const space = await add("spaces", "user_id,name", [uid, "Math"]);
  const project = await add("projects", "user_id,space_id,name", [uid, space, "Study"]);
  const mat = crypto.randomUUID(),
    path = [uid, project, mat, "notes.txt"].join("/");
  await add("materials", "id,user_id,project_id,file_name,file_path,status", [
    mat,
    uid,
    project,
    "notes.txt",
    path,
    "ready",
  ]);
  const concept = await add("concepts", "project_id,name,source_material_id", [project, "Algebra", mat]);
  await db.exec("set test.uid='" + uid + "';set role authenticated");
  await db.exec("update profiles set display_name='Learner'");
  for (const sql of [
    "update profiles set is_admin=true",
    "delete from profiles",
    "select * from assessment_questions",
    "update assessments set score=100",
    "insert into materials default values",
    "select public.reserve_orphan('x')",
  ]) {
    await assert.rejects(db.exec(sql), (e) => e.code === "42501");
  }
  assert.equal(
    await scalar(
      "select has_function_privilege('authenticated','public.match_chunks(vector,uuid,integer,double precision)','execute')",
    ),
    false,
  );
  await db.exec("set test.uid='" + other + "'");
  assert.equal(await scalar("select count(*) from projects"), 0);
  await assert.rejects(
    add("projects", "space_id,user_id,name", [space, other, "cross-owner"]),
    (e) => e.code === "42501",
  );
  await db.exec("reset role;set role service_role");
  const row = {
    concept_id: concept,
    question_type: "mcq",
    question_text: "test",
    options: ["a", "b"],
    difficulty: 3,
    correct_answer: "a",
    llm_response: { correct_answer: "a" },
  };
  const quiz = (rows) =>
    scalar("select create_quiz($1,$2,$3,$4)", [uid, project, mat, JSON.stringify(rows)]);
  await assert.rejects(quiz([row, { ...row, difficulty: 7 }]), (e) => e.code === "23514");
  assert.equal(await scalar("select count(*) from assessments"), 0);
  const answer = (a, i, score, u = uid, p = project) =>
    scalar("select record_answer($1,$2,$3,$4,'x',$5,$6,'feedback',null)", [
      u,
      p,
      a.assessmentId,
      a.questions[i].id,
      score,
      score >= 70,
    ]);
  await add("concept_mastery", "user_id,project_id,concept_id,mastery_score,assessment_count", [
    uid,
    project,
    concept,
    0,
    0,
  ]);
  const a = await quiz([row, row]);
  assert(!JSON.stringify(a).includes("correct_answer"));
  assert.equal(await answer(a, 0, 100, other), null);
  assert.equal(await answer(a, 0, 100, uid, crypto.randomUUID()), null);
  assert.equal((await answer(a, 0, 0)).isComplete, false);
  assert.equal(await answer(a, 0, 100), null);
  assert.equal((await answer(a, 1, 100)).totalScore, 50);
  const b = await quiz([row]);
  assert.equal((await answer(b, 0, 100)).masteryDeltas[0].newScore, 70);
  assert.equal(await answer(b, 0, 100), null);
  assert.equal(await scalar("select assessment_count from concept_mastery"), 2);
  assert.equal(await scalar("select count(*) from mistakes"), 1);
  for (let i = 0; i < 13; i++)
    assert.equal(await scalar("select reserve_request($1,'generate')", [uid]), i < 12);
  assert.equal(await scalar("select reserve_orphan($1)", [path]), false);
  // Simulate failure after answer grading. The transaction must roll back every derived write.
  const c = await quiz([row]);
  await db.exec(
    "reset role;alter table activity_events add constraint test_failure check(false) not valid;set role service_role",
  );
  await assert.rejects(answer(c, 0, 0), (e) => e.code === "23514");
  assert.equal(
    await scalar("select answered_at from assessment_questions where id=$1", [c.questions[0].id]),
    null,
  );
  assert.equal(await scalar("select assessment_count from concept_mastery"), 2);
  assert.equal(await scalar("select occurrence_count from mistakes"), 1);
  await db.exec(
    "reset role;alter table activity_events drop constraint test_failure;set role service_role",
  );
  assert.equal((await answer(c, 0, 0)).totalScore, 0);
  assert.equal(await scalar("select occurrence_count from mistakes"), 2);
  const vec = JSON.stringify(Array(1536).fill(1));
  await add("material_chunks", "material_id,project_id,chunk_index,content,embedding", [
    mat,
    project,
    0,
    "fixture",
    vec,
  ]);
  assert.equal(
    await scalar("select count(*) from search_study_chunks($1,$2,$3)", [vec, project, mat]),
    1,
  );
  assert.equal(
    await scalar("select count(*) from search_study_chunks($1,$2,$3)", [
      vec,
      project,
      crypto.randomUUID(),
    ]),
    0,
  );
  await db.query(
    "insert into material_chunks(material_id,project_id,chunk_index,content) select $1,$2,i,'sample' from generate_series(1,100) i",
    [mat, project],
  );
  assert.equal(await scalar("select count(*) from quiz_evidence($1,$2)", [project, mat]), 15);
  assert.equal(await scalar("select max(chunk_index) from quiz_evidence($1,$2)", [project, mat]), 100);
  assert.equal(await scalar("select count(*) from assessments where followup_pending"), 3);
  const report = await db.exec(fs.readFileSync("scripts/learning-preflight.sql", "utf8"));
  assert.equal(report.at(-2).rows.length, 0);
  await db.exec("delete from spaces");
  assert.equal(await scalar("select path from storage_cleanup"), path);
  console.log("PostgreSQL integration checks passed");
} catch (e) {
  console.error(e.message, e.code, e.where, e.position, e.stack.split("\n").slice(-2));
  process.exitCode = 1;
} finally {
  await db.close();
}

