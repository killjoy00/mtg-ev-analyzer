// Profile progress uses Live sets and finalized standings supplied by the caller.
function num(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function countAchievement(id, label, description, current, target) {
  const safeCurrent = Math.max(0, num(current));
  const safeTarget = Math.max(1, num(target, 1));
  return {
    id,
    label,
    description,
    unlocked: safeCurrent >= safeTarget,
    current: Math.min(safeCurrent, safeTarget),
    target: safeTarget,
    progress_text: `${Math.min(safeCurrent, safeTarget)}/${safeTarget}`,
  };
}

function flagAchievement(id, label, description, unlocked, progressText = '') {
  return {
    id,
    label,
    description,
    unlocked: Boolean(unlocked),
    current: unlocked ? 1 : 0,
    target: 1,
    progress_text: progressText || (unlocked ? 'Unlocked' : 'Locked'),
  };
}

export function buildAchievements({ summary, bySet, byMode, streak, dailyHistory, environmentTotal }) {
  const games = num(summary.games);
  const environmentsPlayed = num(summary.environments_played);
  const bestScore = num(summary.best_score);
  const challengeWins = num(summary.challenge_wins);
  const cube = bySet.find((row) => row.set_id === 'powered-cube');
  const draftRun = byMode.find((row) => row.mode === 'draft_run');
  const finalizedPercentiles = dailyHistory.filter(row=>row.final!==false).map((row) => num(row.percentile, 0)).filter((value) => value > 0);
  const bestPercentile = finalizedPercentiles.length ? Math.min(...finalizedPercentiles) : null;
  const topTenFinishes = finalizedPercentiles.filter((value) => value <= 10).length;
  const specialist = [...bySet].filter((row) => num(row.games) >= 5)
    .sort((a,b)=>num(b.average_score)-num(a.average_score)||num(b.games)-num(a.games))[0] || null;
  const specialistUnlocked = Boolean(specialist && num(specialist.average_score) >= 85);
  const specialistProgress = specialist
    ? `${String(specialist.set_id || '').toUpperCase()} · ${num(specialist.average_score).toFixed(1)} avg over ${num(specialist.games)} appearances`
    : '5 appearances · 85+ average';
  const archiveComplete = environmentTotal > 0
    ? countAchievement('archive_complete', 'Archive Complete', 'Play every environment currently available in Pack One.', environmentsPlayed, environmentTotal)
    : flagAchievement('archive_complete', 'Archive Complete', 'Play every environment currently available in Pack One.', false, 'Catalog temporarily unavailable');

  return [
    countAchievement('first', 'First Pack', 'Complete your first scored Pack One game.', games, 1),
    countAchievement('ten_games', 'Settling In', 'Complete 10 scored games.', games, 10),
    countAchievement('fifty_games', 'Draft Regular', 'Complete 50 scored games.', games, 50),
    countAchievement('hundred_games', 'Century', 'Complete 100 scored games.', games, 100),
    countAchievement('first_run','First Draft Run','Finish all eight decisions in a Draft Run.',num(draftRun?.games),1),
    countAchievement('ten_runs','Ten Runs','Finish ten Draft Runs.',num(draftRun?.games),10),
    flagAchievement('run_specialist','Draft Run Specialist','Average 80+ across at least 20 Draft Runs.',num(draftRun?.games)>=20&&num(draftRun?.average_score)>=80,`${Math.min(num(draftRun?.games),20)}/20 runs · ${num(draftRun?.average_score).toFixed(1)} avg`),
    flagAchievement('set_specialist','Set Specialist','Average 85+ across at least five appearances in one environment.',specialistUnlocked,specialistProgress),
    flagAchievement('perfect', 'Perfect 100', 'Post a 100-point result.', bestScore >= 100, `${bestScore}/100 best`),
    countAchievement('streak3', 'Three in a Row', 'Complete ranked Daily Challenges on three consecutive game days.', streak, 3),
    countAchievement('streak7', 'One-Week Heater', 'Reach a seven-day Daily streak.', streak, 7),
    countAchievement('streak30', 'Daily Ritual', 'Reach a 30-day Daily streak.', streak, 30),
    countAchievement('explorer5', 'Archive Explorer', 'Play five different environments.', environmentsPlayed, 5),
    countAchievement('explorer10', 'Format Traveler', 'Play ten different environments.', environmentsPlayed, 10),
    countAchievement('explorer20', 'Deep Archive', 'Play twenty different environments.', environmentsPlayed, 20),
    archiveComplete,
    countAchievement('cube_first', 'Power Nine', 'Complete a Powered Cube Pack Run.', num(cube?.games), 1),
    countAchievement('cube_ten', 'Cube Regular', 'Complete ten Powered Cube Pack Runs.', num(cube?.games), 10),
    countAchievement('challenge5', 'Five Up', 'Beat the target score in five challenges.', challengeWins, 5),
    countAchievement('challenge25', 'Table Captain', 'Beat the target score in twenty-five challenges.', challengeWins, 25),
    flagAchievement('top25', 'Top Quarter', 'Finish in the top 25% of a Daily leaderboard with at least 10 players.', bestPercentile != null && bestPercentile <= 25, bestPercentile ? `Top ${bestPercentile}% best` : 'No qualifying Daily yet'),
    flagAchievement('top10', 'Top Ten Percent', 'Finish in the top 10% of a Daily leaderboard with at least 10 players.', bestPercentile != null && bestPercentile <= 10, bestPercentile ? `Top ${bestPercentile}% best` : 'No qualifying Daily yet'),
    countAchievement('top10_repeat','Repeat Contender','Finish in the top 10% on three finalized Daily leaderboards with at least 10 players.',topTenFinishes,3),
    flagAchievement('top1', 'One Percent', 'Finish in the top 1% of a Daily leaderboard with at least 10 players.', bestPercentile === 1, bestPercentile ? `Top ${bestPercentile}% best` : 'No qualifying Daily yet'),
  ];
}
