CREATE INDEX CONCURRENTLY IF NOT EXISTS publications_subtopic_timeline_idx ON publications (business_line, sub_topic, timeline_at DESC, article_id DESC) WHERE visibility = 'public' AND eligible;
