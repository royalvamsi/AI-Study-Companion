-- Read only. Run in a trusted admin SQL session, never in a browser client.
begin transaction read only;
select id,created_at from public.profiles where is_admin order by created_at;
select count(*) as projects_with_unexpected_owner from public.projects p
 join public.spaces s on p.space_id=s.id where p.user_id<>s.user_id;
select count(*) as unexpected_material_owners_or_paths from public.materials m
 join public.projects p on m.project_id=p.id
 where p.user_id<>m.user_id or m.file_path not like m.user_id::text||'/'||m.project_id::text||'/%';
select count(*) as orphan_assessments from public.assessments a
 where not exists(select from public.assessment_questions q where q.assessment_id=a.id);
select count(*) as completed_unlinked_questions from public.assessment_questions q
 join public.assessments a on a.id=q.assessment_id where a.status='completed' and q.concept_id is null;
-- Recompute chronological weighted scores into a report. Do not overwrite historic data automatically.
with recursive samples as (
 select a.user_id,a.project_id,q.concept_id,a.id,a.completed_at,avg(q.score) as score
 from public.assessments a join public.assessment_questions q on q.assessment_id=a.id
 join public.concepts c on c.id=q.concept_id and c.project_id=a.project_id
 where a.status='completed' and q.is_correct is not null and q.score is not null
 group by a.user_id,a.project_id,q.concept_id,a.id,a.completed_at
), ranked as (
 select *,row_number() over(partition by user_id,project_id,concept_id order by completed_at,id) as n
 from samples
), replay as (
 select user_id,project_id,concept_id,n,round(score,2) as expected from ranked where n=1
 union all
 select k.user_id,k.project_id,k.concept_id,k.n,round(r.expected*0.6+k.score*0.4,2)
 from replay r join ranked k using(user_id,project_id,concept_id) where k.n=r.n+1
), latest as (
 select distinct on(user_id,project_id,concept_id) * from replay order by user_id,project_id,concept_id,n desc
)
select user_id,project_id,concept_id,assessment_count,n as expected_count,mastery_score,expected as expected_score
from latest full join public.concept_mastery using(user_id,project_id,concept_id)
where coalesce(n,0)<>coalesce(assessment_count,0) or coalesce(expected,0)<>coalesce(mastery_score,0);
rollback;
