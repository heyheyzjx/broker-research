CREATE INDEX CONCURRENTLY IF NOT EXISTS publications_business_timeline_idx ON publications (business_line, priority, timeline_at DESC, article_id DESC) WHERE visibility = 'public' AND eligible;
