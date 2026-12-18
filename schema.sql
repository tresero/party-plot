-- Applied on every start; keep it idempotent.
-- Series → episodes → clips → takes. Library elements (characters, locations, props) belong to a series.

create table if not exists series (
  id           bigserial primary key,
  title        text not null,
  aspect_ratio text not null default '9:16',
  created_at   timestamptz not null default now()
);

create table if not exists episodes (
  id         bigserial primary key,
  series_id  bigint not null references series on delete cascade,
  number     int not null,
  title      text not null,
  script     text,                       -- the imported reading copy, verbatim
  created_at timestamptz not null default now(),
  unique (series_id, number)
);

create table if not exists clips (
  id         bigserial primary key,
  episode_id bigint not null references episodes on delete cascade,
  number     int not null,
  title      text not null,              -- the beat title from the script, e.g. "The Cash Slap"
  duration   int,                        -- target seconds
  prompt     text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (episode_id, number)
);

create table if not exists elements (
  id          bigserial primary key,
  series_id   bigint not null references series on delete cascade,
  kind        text not null check (kind in ('character', 'location', 'prop')),
  name        text not null,
  description text not null default '',
  voice_url   text,                      -- optional: public https link to a voice sample
  created_at  timestamptz not null default now()
);
create unique index if not exists elements_name_idx on elements (series_id, kind, lower(name));

create table if not exists element_images (
  id         bigserial primary key,
  element_id bigint not null references elements on delete cascade,
  path       text not null,              -- relative to data/media
  prompt     text,                       -- null when uploaded
  model      text,
  cost       numeric,
  is_primary boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists clip_elements (
  clip_id    bigint not null references clips on delete cascade,
  element_id bigint not null references elements on delete cascade,
  primary key (clip_id, element_id)
);

-- One row per generation attempt. Also the work queue (claimed with FOR UPDATE SKIP LOCKED).
create table if not exists takes (
  id         bigserial primary key,
  clip_id    bigint not null references clips on delete cascade,
  version    int not null,               -- v1, v2, … per clip
  model      text not null,
  prompt     text not null,              -- exactly what was sent
  params     jsonb not null default '{}',
  inputs     jsonb not null default '{}',-- { images: [{path, label}], first_frame?, voices: [{url, label}] }
  job_id     text,
  status     text not null default 'pending'
             check (status in ('pending', 'submitting', 'in_progress', 'completed', 'failed')),
  cost       numeric,
  video_path text,                       -- relative to data/media
  error      text,
  kept       boolean,                    -- null = unreviewed
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (clip_id, version)
);
create index if not exists takes_status_idx on takes (status);
