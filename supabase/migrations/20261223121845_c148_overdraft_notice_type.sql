-- Commit the enum value before the statement scheduler uses it.
alter type public.notification_type add value if not exists 'OVERDRAFT_INTEREST';
