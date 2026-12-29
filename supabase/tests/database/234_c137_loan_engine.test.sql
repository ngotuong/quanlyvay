begin;
create extension if not exists pgtap with schema extensions;
select plan(2);

-- Update deliberately when changing either half of the effective engine.
select is(
  md5(pg_get_functiondef('private.calculate_with_pauses(uuid,date,datemultirange)'::regprocedure)),
  '9da56bc8e8196d6402c8592c80e54ad1',
  'C138: daily accrual and portfolio filtering match the reviewed definition'
);
select is(
  md5(pg_get_functiondef('private.calculate_loan_json(uuid,date)'::regprocedure)),
  'c4be4cec46e8a609ab9ddfaea854e895',
  'C137: principal wait and reminder logic match the reviewed definition'
);

select * from finish();
rollback;
