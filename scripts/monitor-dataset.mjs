import fs from 'node:fs/promises';
import path from 'node:path';

const statusFile = path.join(process.env.DATASET_RESULTS_DIR || 'results/advanced-research', 'runner-status.json');
console.log(`Monitoring ${statusFile}. Press Ctrl+C to stop monitoring.`);

let prior = '';
for (;;) {
  try {
    const raw = await fs.readFile(statusFile, 'utf8');
    const status = JSON.parse(raw);
    const position = status.questionNumber ? `${status.questionNumber}/${status.total ?? 150}` : '-';
    const line = `[${status.updatedAt}] ${status.state}/${status.phase} | #${position} ${status.job?.id || '-'} ${status.job?.topic || ''} | saved=${status.completed ?? 0} | chars=${status.answerChars ?? 0} | stable=${Math.round((status.stableForMs || 0) / 1000)}s${status.error ? ` | ERROR: ${status.error}` : ''}`;
    if (line !== prior) { console.log(line); prior = line; }
    if (['completed', 'stopped'].includes(status.state)) break;
  } catch (error) {
    if (error?.code === 'ENOENT') console.log('Waiting for runner-status.json; start the dataset runner first.');
    else console.error(error.message);
  }
  await new Promise((resolve) => setTimeout(resolve, 2000));
}
