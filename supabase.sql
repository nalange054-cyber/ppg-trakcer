-- Run this whole file once in Supabase: SQL Editor > New query > paste > Run

create table public.teams (
  code         text primary key check (code ~ '^[A-Z0-9]{6}$'),
  name         text not null default '',
  pin_hash     text not null,
  pin_fails    int  not null default 0,
  locked_until timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create table public.players (
  team_code text not null references public.teams(code) on delete cascade,
  slot      int  not null check (slot between 0 and 14),
  name      text not null default '',
  primary key (team_code, slot)
);

create table public.games (
  team_code  text not null references public.teams(code) on delete cascade,
  game_no    int  not null check (game_no between 1 and 30),
  played_on  date,
  opponent   text not null default '',
  team_total int check (team_total >= 0),
  primary key (team_code, game_no)
);

create table public.game_scores (
  team_code text not null,
  game_no   int  not null,
  slot      int  not null,
  points    int  not null check (points >= 0),
  primary key (team_code, game_no, slot),
  foreign key (team_code, game_no) references public.games(team_code, game_no) on delete cascade,
  foreign key (team_code, slot)    references public.players(team_code, slot)  on delete cascade
);

-- Lock the tables so only your server (service_role key) can touch them.
alter table public.teams       enable row level security;
alter table public.players     enable row level security;
alter table public.games       enable row level security;
alter table public.game_scores enable row level security;

-- Saves a whole team in one all-or-nothing step.
create or replace function public.save_team(p_code text, p_state jsonb)
returns void language plpgsql as $$
begin
  update public.teams
     set name = left(coalesce(p_state->>'team', ''), 40), updated_at = now()
   where code = p_code;
  if not found then raise exception 'no such team'; end if;

  delete from public.players where team_code = p_code;  -- also removes their scores
  delete from public.games   where team_code = p_code;

  insert into public.players (team_code, slot, name)
  select p_code, (t.ord - 1)::int, left(coalesce(t.nm, ''), 30)
    from jsonb_array_elements_text(p_state->'players') with ordinality as t(nm, ord);

  insert into public.games (team_code, game_no, played_on, opponent, team_total)
  select p_code, g.ord::int, nullif(g.val->>'d', '')::date,
         left(coalesce(g.val->>'o', ''), 60), nullif(g.val->>'t', '')::int
    from jsonb_array_elements(p_state->'games') with ordinality as g(val, ord);

  insert into public.game_scores (team_code, game_no, slot, points)
  select p_code, g.ord::int, (s.ord - 1)::int, s.val::int
    from jsonb_array_elements(p_state->'games') with ordinality as g(val, ord),
         jsonb_array_elements_text(g.val->'p') with ordinality as s(val, ord)
   where s.val ~ '^[0-9]+$';
end $$;

-- Reads a whole team back in the shape the website uses.
create or replace function public.get_team(p_code text)
returns jsonb language sql stable as $$
  select jsonb_build_object(
    'team', t.name,
    'players', coalesce((select jsonb_agg(p.name order by p.slot)
                           from public.players p where p.team_code = t.code), '[]'::jsonb),
    'games', coalesce((
      select jsonb_agg(jsonb_build_object(
               'd', coalesce(g.played_on::text, ''),
               'o', g.opponent,
               't', coalesce(g.team_total::text, ''),
               'p', coalesce((select jsonb_agg(coalesce(s.points::text, '') order by pl.slot)
                                from public.players pl
                                left join public.game_scores s
                                  on s.team_code = g.team_code and s.game_no = g.game_no and s.slot = pl.slot
                               where pl.team_code = g.team_code), '[]'::jsonb)
             ) order by g.game_no)
        from public.games g where g.team_code = t.code), '[]'::jsonb))
  from public.teams t where t.code = p_code;
$$;

revoke all on function public.save_team(text, jsonb) from public, anon, authenticated;
revoke all on function public.get_team(text)         from public, anon, authenticated;
