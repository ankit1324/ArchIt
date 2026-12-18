-- AI photo requests carry more for the admin to work from. Additive only.
--
-- extra_paths: up to two more views of the same house (other angles), so the
--              image tool sees its real shape and does not redesign it.
-- map_path:    a satellite picture of the spot the design is pinned to, when it
--              is pinned. NULL for designs with no map pin.
-- Both are objects in the private ai-photos bucket, next to input_path.
ALTER TABLE ai_photo_requests
  ADD COLUMN IF NOT EXISTS extra_paths TEXT[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(extra_paths) <= 2),
  ADD COLUMN IF NOT EXISTS map_path TEXT
    CHECK (map_path IS NULL OR char_length(map_path) <= 200);
