// A completed Custom Practice result stays in the owner's run history.
// The session marker, not the set list or score, decides performance eligibility.
// Match the immutable result key and owner using the session primary key.
// Only cast canonical UUID keys; legacy and arbitrary client IDs stay safe.
export function standardGameResultSql(alias='game_results') {
  if(!/^[a-z_][a-z0-9_]*$/.test(alias))throw Error('Invalid result alias');
  return `NOT EXISTS (SELECT 1 FROM draft_run_sessions custom_session WHERE custom_session.practice_filters IS NOT NULL AND custom_session.player_id=${alias}.player_id AND custom_session.id=CASE WHEN ${alias}.client_result_id ~ '^draft-run:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}
}
 THEN substring(${alias}.client_result_id FROM 11)::uuid END)`;
}
