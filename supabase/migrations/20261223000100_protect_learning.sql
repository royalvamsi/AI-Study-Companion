-- Apply together with the server routes. All privileged RPCs run as invoker.
begin;
alter default privileges in schema public revoke all on tables from authenticated, anon;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;
revoke insert,update,delete,truncate,references,trigger on public.profiles from authenticated,anon;
grant update(display_name,avatar_url) on public.profiles to authenticated;
revoke all on public.assessment_questions from authenticated,anon;
revoke insert,update,delete,truncate,references,trigger on public.assessments,public.mistakes,
 public.concept_mastery,public.learning_context,public.recommendations,public.material_chunks,
 public.concepts,public.activity_events,public.messages from authenticated,anon;
grant update(is_dismissed,status,updated_at) on public.recommendations to authenticated;
revoke insert,update on public.materials from authenticated;
drop policy if exists materials_storage_update on storage.objects;
drop policy if exists materials_storage_delete on storage.objects;
drop policy if exists materials_storage_upload on storage.objects;
alter policy projects_owner on public.projects with check
 (auth.uid()=user_id and exists(select 1 from public.spaces s where s.id=space_id and s.user_id=auth.uid()));
alter policy conversations_owner on public.conversations with check
 (auth.uid()=user_id and exists(select 1 from public.projects p where p.id=project_id and p.user_id=auth.uid()));

revoke execute on function public.match_chunks(vector,uuid,int,float) from public,anon,authenticated;
alter function public.match_chunks(vector,uuid,int,float) security invoker;
grant execute on function public.match_chunks(vector,uuid,int,float) to service_role;

-- Fixed windows shared by all server instances.
create table public.request_windows (
 user_id uuid references public.profiles on delete cascade, feature text,
 started timestamptz not null, hits int not null, primary key(user_id,feature)
);
alter table public.request_windows enable row level security;
create function public.reserve_request(p_user uuid,p_feature text) returns boolean
language plpgsql set search_path='' as $$
declare n int; quota int; bucket timestamptz:=date_trunc('hour',now());
begin
 quota:=case p_feature when 'tutor' then 60 when 'generate' then 12 when 'grade' then 100
 when 'growth' then 12 when 'upload' then 20 else 0 end;
 if quota=0 then return false; end if;
 insert into public.request_windows as w values(p_user,p_feature,bucket,1)
 on conflict(user_id,feature) do update set started=bucket,
 hits=case when w.started=bucket then w.hits+1 else 1 end returning hits into n;
 return n<=quota;
end $$;

-- Never reuse deleted paths. The same transaction queues cascading deletes.
create table public.storage_cleanup (
 path text primary key, queued_at timestamptz not null default now(), removed_at timestamptz
);
alter table public.storage_cleanup enable row level security;
create index storage_cleanup_pending on public.storage_cleanup(queued_at) where removed_at is null;
create function public.material_path_guard() returns trigger language plpgsql
security definer set search_path='' as $$
begin
 if tg_op='DELETE' then
   if old.file_path like old.user_id::text||'/'||old.project_id::text||'/%'
     and old.file_path !~ '(^|/)[.]{1,2}(/|$)' then
     insert into public.storage_cleanup(path) values(old.file_path) on conflict do nothing;
   end if;
   return old;
 end if;
 perform pg_advisory_xact_lock(hashtextextended(new.file_path,0));
 if not exists(select 1 from public.projects where id=new.project_id and user_id=new.user_id)
 or new.file_path not like new.user_id::text||'/'||new.project_id::text||'/'||new.id::text||'/%'
 or exists(select 1 from public.storage_cleanup where path=new.file_path) then
   raise exception 'Invalid or retired storage path';
 end if;
 return new;
end $$;
create trigger protect_material_path before insert or update of file_path,project_id,user_id on public.materials
 for each row execute function public.material_path_guard();
create trigger queue_material_cleanup after delete on public.materials
 for each row execute function public.material_path_guard();
create function public.reserve_orphan(p_path text) returns boolean language plpgsql set search_path='' as $$
begin
 perform pg_advisory_xact_lock(hashtextextended(p_path,0));
 if exists(select 1 from public.materials where file_path=p_path) then return false; end if;
 insert into public.storage_cleanup(path) values(p_path) on conflict(path) do update set removed_at=null;
 return true;
end $$;

create function public.create_quiz(p_user uuid,p_project uuid,p_material uuid,p_rows jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare a uuid; row_data jsonb; q uuid; cid uuid; result jsonb:='[]';
begin
 perform 1 from public.projects p join public.materials m on m.project_id=p.id
 where p.id=p_project and p.user_id=p_user and m.user_id=p_user and m.id=p_material and m.status='ready' for share;
 if not found or jsonb_array_length(p_rows) not between 1 and 10 then raise exception 'Invalid quiz'; end if;
 insert into public.assessments(user_id,project_id,question_count)
 values(p_user,p_project,jsonb_array_length(p_rows)) returning id into a;
 for row_data in select value from jsonb_array_elements(p_rows) loop
   cid:=(row_data->>'concept_id')::uuid;
   if cid is not null and not exists(select 1 from public.concepts where id=cid and project_id=p_project
      and source_material_id=p_material) then raise exception 'Invalid concept'; end if;
   insert into public.assessment_questions(assessment_id,concept_id,question_type,question_text,options,
     correct_answer,difficulty,llm_response)
   values(a,cid,(row_data->>'question_type')::public.question_type,row_data->>'question_text',
     row_data->'options',row_data->>'correct_answer',(row_data->>'difficulty')::int,row_data->'llm_response')
   returning id into q;
   result:=result||jsonb_build_array(jsonb_build_object('id',q,'conceptId',cid,'type',row_data->>'question_type',
     'text',row_data->>'question_text','options',row_data->'options','difficulty',row_data->'difficulty',
     'hint',row_data#>>'{llm_response,hint}'));
 end loop;
 return jsonb_build_object('assessmentId',a,'questions',result);
end $$;
alter table public.assessments add column followup_pending boolean not null default false;
create index pending_quiz_followup on public.assessments(completed_at) where followup_pending;

-- Serialize completions in a project, including simultaneous quizzes on the same concept.
create function public.record_answer(p_user uuid,p_project uuid,p_assessment uuid,p_question uuid,
 p_answer text,p_score int,p_correct boolean,p_feedback text,p_rubric jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare
 expected int; final_score int; item record; prior numeric; updated numeric; n int;
 direction text; deltas jsonb:='[]'; stamp timestamptz;
begin
 perform 1 from public.projects where id=p_project and user_id=p_user for update;
 if not found then return null; end if;
 select question_count into expected from public.assessments where id=p_assessment and project_id=p_project
 and user_id=p_user and status='in_progress' and mastery_processed_at is null for update;
 if not found then return null; end if;
 if p_score not between 0 and 100 or p_correct is null or p_score is null then raise exception 'Invalid grade'; end if;
 stamp:=clock_timestamp();
 update public.assessment_questions set user_answer=p_answer,score=p_score,is_correct=p_correct,
 feedback=p_feedback,answered_at=stamp,llm_response=coalesce(llm_response,'{}')||jsonb_build_object('evaluation',p_rubric)
 where id=p_question and assessment_id=p_assessment and answered_at is null;
 if not found then return null; end if;
 if (select count(*) from public.assessment_questions where assessment_id=p_assessment)<>expected then
   raise exception 'Incomplete question set';
 end if;
 if exists(select 1 from public.assessment_questions where assessment_id=p_assessment and answered_at is null) then
   return jsonb_build_object('isComplete',false,'totalScore',null,'masteryDeltas',deltas);
 end if;
 select round(avg(score)) into final_score from public.assessment_questions where assessment_id=p_assessment;
 for item in
   select c.id,c.name,avg(q.score) as performance from public.assessment_questions q
   join public.concepts c on c.id=q.concept_id and c.project_id=p_project
   where q.assessment_id=p_assessment group by c.id,c.name order by c.id
 loop
   select mastery_score,assessment_count into prior,n from public.concept_mastery
   where user_id=p_user and project_id=p_project and concept_id=item.id for update;
   prior:=coalesce(prior,0); n:=coalesce(n,0)+1;
   updated:=round(case when n=1 then item.performance else prior*0.6+item.performance*0.4 end,2);
   direction:=case when (n=1 and updated<40) or (n>1 and updated-prior < -5) then 'NEEDS_ATTENTION'
     when (n=1 and updated>=70) or (n>1 and updated-prior>5) then 'IMPROVING' else 'STABLE' end;
   insert into public.concept_mastery(project_id,user_id,concept_id,mastery_score,previous_score,trend,assessment_count,last_assessed_at)
   values(p_project,p_user,item.id,updated,prior,direction,n,stamp)
   on conflict(project_id,user_id,concept_id) do update set mastery_score=updated,previous_score=prior,
     trend=direction,assessment_count=n,last_assessed_at=stamp,updated_at=stamp;
   deltas:=deltas||jsonb_build_array(jsonb_build_object('conceptId',item.id,'conceptName',item.name,
     'previousScore',prior,'newScore',updated,'scoreDelta',updated-prior,'trend',direction));
 end loop;
 for item in
   select c.id,q.id as qid,q.question_text from public.assessment_questions q
   join public.concepts c on c.id=q.concept_id and c.project_id=p_project
   where q.assessment_id=p_assessment and q.is_correct=false
 loop
   update public.mistakes set occurrence_count=occurrence_count+1,last_occurred_at=stamp,
     question_id=item.qid,question_text=item.question_text
   where id=(select id from public.mistakes where user_id=p_user and project_id=p_project
     and concept_id=item.id order by last_occurred_at desc limit 1);
   if not found then
     insert into public.mistakes(project_id,user_id,concept_id,question_id,question_text,mistake_type,last_occurred_at)
     values(p_project,p_user,item.id,item.qid,item.question_text,'FACTUAL',stamp);
   end if;
 end loop;
 update public.assessments set status='completed',followup_pending=true,score=final_score,completed_at=stamp,mastery_processed_at=stamp
 where id=p_assessment;
 insert into public.activity_events(project_id,user_id,event_type,payload)
 values(p_project,p_user,'MASTERY_UPDATED',jsonb_build_object('assessmentId',p_assessment)),
 (p_project,p_user,'ASSESSMENT_COMPLETED',jsonb_build_object('assessmentId',p_assessment,'score',final_score));
 return jsonb_build_object('isComplete',true,'totalScore',final_score,'masteryDeltas',deltas);
end $$;

revoke all on public.request_windows, public.storage_cleanup from public,authenticated,anon;
grant all on public.request_windows, public.storage_cleanup to service_role;
revoke all on function public.reserve_request,public.material_path_guard,public.reserve_orphan,
 public.create_quiz,public.record_answer from public,anon,authenticated;
grant execute on function public.reserve_request,public.reserve_orphan,public.create_quiz,public.record_answer to service_role;
-- New ingestion keys avoid deleting or rewriting legacy duplicates during rollout.
alter table public.material_chunks add column ingestion_key text unique;
alter table public.concepts add column ingestion_key text unique;

-- Filter before ordering so other materials cannot occupy the result window.
create function public.search_study_chunks(query_embedding vector(1536), match_project_id uuid,
 match_material_id uuid default null, match_count int default 8, match_threshold float default 0.7)
returns table(id uuid, material_id uuid, content text, page_number int, similarity float)
language sql stable security invoker set search_path=pg_catalog,public,extensions as $$
 select mc.id, mc.material_id, mc.content, mc.page_number, 1-(mc.embedding <=> query_embedding)
 from public.material_chunks mc join public.materials m on m.id=mc.material_id and m.project_id=mc.project_id
 join public.projects p on p.id=m.project_id and p.user_id=m.user_id
 where mc.project_id=match_project_id and m.status='ready'
 and (match_material_id is null or mc.material_id=match_material_id)
 and 1-(mc.embedding <=> query_embedding)>match_threshold
 order by mc.embedding <=> query_embedding limit least(100,greatest(1,match_count))
$$;
revoke all on function public.search_study_chunks from public,anon,authenticated;
grant execute on function public.search_study_chunks to service_role;
-- Spread the bounded evidence window over the entire selected material.
create function public.quiz_evidence(p_project uuid,p_material uuid)
returns table(id uuid,content text,page_number integer,chunk_index integer)
language sql stable security invoker set search_path='' as $$
 with ranked as (
   select c.id,c.content,c.page_number,c.chunk_index,
     row_number() over (order by c.chunk_index,c.id) as seq,count(*) over () as n
   from public.material_chunks c where c.project_id=p_project and c.material_id=p_material
 )
 select r.id,r.content,r.page_number,r.chunk_index from ranked r
 where r.n<=15 or r.seq in (select 1+round((r.n-1)*i/14.0) from generate_series(0,14) i)
 order by r.seq
$$;
revoke all on function public.quiz_evidence from public,anon,authenticated;
grant execute on function public.quiz_evidence to service_role;
commit;
