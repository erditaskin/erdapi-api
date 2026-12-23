-- Run only in the Puffloop tenant reporting database as an authorised operator.
-- UTC activity days, measured from the first observed shot in the 30 day sample.
-- Day 1 and day 7 use only cohorts whose full return day has elapsed.
BEGIN READ ONLY;
SET LOCAL search_path=puffloop,pg_catalog;
SET LOCAL timezone='UTC';
WITH shots AS (
 SELECT DISTINCT user_id, occurred_at::date AS day, variant
 FROM loop_events WHERE event='shot' AND occurred_at >= now()-interval '30 days'
), firsts AS (
 SELECT DISTINCT ON (user_id) user_id, day, variant FROM shots ORDER BY user_id,day
), outcomes AS (
 SELECT f.*,exists(SELECT FROM shots s WHERE s.user_id=f.user_id AND s.day=f.day+1) AS d1,
 exists(SELECT FROM shots s WHERE s.user_id=f.user_id AND s.day=f.day+7) AS d7 FROM firsts f
)
SELECT variant, count(*) AS observed_players,
 count(*) FILTER(WHERE day+1<current_date) AS eligible_day1,
 round(100*avg(d1::int) FILTER(WHERE day+1<current_date),2) AS day1_pct,
 count(*) FILTER(WHERE day+7<current_date) AS eligible_day7,
 round(100*avg(d7::int) FILTER(WHERE day+7<current_date),2) AS day7_pct
FROM outcomes GROUP BY variant ORDER BY variant;

SELECT variant,event,mode,count(DISTINCT user_id) AS players,count(*) AS events,
 round(avg(amount),2) AS mean_value FROM loop_events
 WHERE occurred_at>=now()-interval '7 days' AND event NOT IN ('ad_value','purchase')
 GROUP BY variant,event,mode ORDER BY variant,event,mode;

-- Observed day 0–6 gross amounts, never combine different currencies.
-- Client estimates are diagnostic only and never credit a player.
WITH firsts AS (
 SELECT DISTINCT ON(user_id) user_id,variant,occurred_at::date AS day FROM loop_events
 WHERE event='shot' ORDER BY user_id,occurred_at
), eligible AS (
 SELECT *,count(*) OVER(PARTITION BY variant) AS players FROM firsts WHERE day+7<=current_date
)
SELECT c.variant,c.players,e.currency,
 sum(e.amount) FILTER(WHERE e.event='ad_value')/1000000.0 AS ad_estimate,
 sum(e.amount) FILTER(WHERE e.event='purchase')/1000000.0 AS gross_iap,
 round(sum(e.amount)/1000000.0/c.players,5) AS observed_per_player
FROM eligible c JOIN loop_events e ON e.user_id=c.user_id
 AND e.occurred_at::date BETWEEN c.day AND c.day+6
 WHERE e.event IN ('ad_value','purchase') AND e.currency IS NOT NULL
 GROUP BY c.variant,c.players,e.currency;

SELECT count(*) AS active_links,sum(starts) AS first_throws_in_sessions,
 count(*) FILTER (WHERE starts>0) AS played_links
 FROM duels WHERE expires_at>now();
COMMIT;
