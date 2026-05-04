-- Migration 0003: Add twilio_call_sid to calls table
ALTER TABLE calls ADD COLUMN IF NOT EXISTS twilio_call_sid VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_calls_twilio_call_sid ON calls(twilio_call_sid) WHERE twilio_call_sid IS NOT NULL;
