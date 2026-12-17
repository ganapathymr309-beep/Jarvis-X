CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  theme TEXT NOT NULL DEFAULT 'jarvis-classic',
  accent_color TEXT NOT NULL DEFAULT '#5ce1e6',
  background_settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  layout_configuration JSONB NOT NULL DEFAULT '{}'::jsonb,
  icon_positions JSONB NOT NULL DEFAULT '{}'::jsonb,
  widget_configuration JSONB NOT NULL DEFAULT '{}'::jsonb,
  font_settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  assistant_name TEXT NOT NULL DEFAULT 'JARVIS',
  assistant_personality TEXT NOT NULL DEFAULT 'calm',
  voice_preference TEXT,
  selected_voice TEXT,
  speech_rate REAL NOT NULL DEFAULT 1,
  speech_pitch REAL NOT NULL DEFAULT 1,
  speech_volume REAL NOT NULL DEFAULT 1,
  wake_word_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  model_preference TEXT NOT NULL DEFAULT 'auto',
  language_preference TEXT NOT NULL DEFAULT 'en-US'
  ,updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sessions (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS conversations (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS messages (
  id UUID PRIMARY KEY,
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content TEXT NOT NULL,
  provider TEXT,
  model TEXT,
  token_usage JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS model_usage (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_tokens_avoided INTEGER NOT NULL DEFAULT 0,
  estimated_cost_avoided NUMERIC(12,8) NOT NULL DEFAULT 0,
  response_latency INTEGER NOT NULL DEFAULT 0,
  routing_reason TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_tasks (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_description TEXT NOT NULL,
  task_type TEXT,
  status TEXT NOT NULL,
  selected_model TEXT,
  execution_metadata JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS connected_devices (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_name TEXT NOT NULL,
  device_type TEXT NOT NULL,
  pairing_code TEXT,
  pairing_expires_at TIMESTAMPTZ,
  credential TEXT,
  paired_at TIMESTAMPTZ,
  last_seen TIMESTAMPTZ,
  connection_status TEXT NOT NULL,
  revoked_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS connected_applications (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  application_name TEXT NOT NULL,
  integration_type TEXT NOT NULL,
  connection_status TEXT NOT NULL,
  encrypted_credentials TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_contact_aliases (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  contact_name TEXT NOT NULL,
  alias TEXT NOT NULL,
  phone_e164 TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE(user_id, alias)
);

CREATE INDEX IF NOT EXISTS conversations_user_updated_idx ON conversations(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS messages_conversation_created_idx ON messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS model_usage_user_created_idx ON model_usage(user_id, created_at DESC);
