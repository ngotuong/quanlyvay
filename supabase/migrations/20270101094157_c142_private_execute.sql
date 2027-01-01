-- Keep explicit grants used by SECURITY INVOKER wrappers and RLS policies.
revoke execute on all functions in schema private from public;
