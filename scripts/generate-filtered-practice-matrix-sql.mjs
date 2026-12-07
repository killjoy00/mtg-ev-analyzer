// Regenerates migrations/0094 from the filter compiler (#1992). The compiler is
// the single source of predicate SQL; tests fail if the migration drifts.
// Once a migration has shipped, write a NEW migration instead of editing it.
import fs from 'node:fs';
import {filteredPracticeMatrixSql} from '../worker/filtered-practice-filters.mjs';
export const MATRIX_MIGRATION='migrations/0094_filtered_practice_matrix.sql';
if(process.argv.includes('--write'))fs.writeFileSync(MATRIX_MIGRATION,filteredPracticeMatrixSql());
else process.stdout.write(filteredPracticeMatrixSql());
