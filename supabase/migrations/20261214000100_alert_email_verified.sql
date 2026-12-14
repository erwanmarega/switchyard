-- Alert emails go to the account's CONFIRMED address, resolved at send time (never stored).

-- security definer so it can read auth.users (not granted to switchyard_api). It is bound to
-- switchyard.current_user_id(), so it can only ever return the caller's own address.
create function switchyard.current_user_verified_email()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select u.email::text
  from auth.users u
  where u.id = switchyard.current_user_id()
    and u.email_confirmed_at is not null
$$;

revoke all on function switchyard.current_user_verified_email() from public;
grant execute on function switchyard.current_user_verified_email() to switchyard_api;

comment on function switchyard.current_user_verified_email() is
  'Confirmed email of the current user (switchyard.user_id), NULL when unconfirmed. Own row only.';

-- Email channels no longer store a recipient.
alter table switchyard.alert_channels drop constraint alert_channels_check;
alter table switchyard.alert_channels add constraint alert_channels_check check (
  (kind = 'discord' and secret is not null)
  or (kind = 'email' and secret is null)
);
