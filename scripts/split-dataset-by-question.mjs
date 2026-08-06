import fs from 'node:fs/promises';
import path from 'node:path';

const source = process.env.DATASET_OUTPUT_FILE || 'results/advanced-research/science42-advanced-research.jsonl';
const outputDir = process.env.SPLIT_OUTPUT_DIR || 'results/advanced-research/by-question';
const overwrite = process.env.SPLIT_OVERWRITE === 'true';

const text = await fs.readFile(source, 'utf8');
const rows = text.split(/\r?\n/).filter(Boolean).map((line, index) => {
  try { return JSON.parse(line); } catch { throw new Error(`源文件第 ${index + 1} 行不是有效 JSON：${source}`); }
});
const seen = new Set();
for (const row of rows) {
  const id = row.metadata?.id;
  if (!/^\d{2}-[1-5]$/.test(id || '')) throw new Error(`无效问题编号：${id || '(missing)'}`);
  if (seen.has(id)) throw new Error(`发现重复问题编号：${id}`);
  seen.add(id);
}

try {
  const existing = await fs.readdir(outputDir);
  if (existing.length && !overwrite) throw new Error(`输出目录已存在内容：${outputDir}。如确认覆盖，请设置 SPLIT_OVERWRITE=true。`);
} catch (error) {
  if (error?.code !== 'ENOENT') throw error;
}
await fs.mkdir(outputDir, { recursive: true });

const manifest = [];
for (const row of rows.sort((left, right) => left.metadata.id.localeCompare(right.metadata.id))) {
  const filename = `${row.metadata.id}.json`;
  await fs.writeFile(path.join(outputDir, filename), JSON.stringify(row, null, 2), 'utf8');
  manifest.push({ id: row.metadata.id, file: filename, topic: row.metadata.topic, answerChars: row.messages?.find((message) => message.role === 'assistant')?.content?.length || 0 });
}
await fs.writeFile(path.join(outputDir, 'manifest.json'), JSON.stringify({ source, count: manifest.length, items: manifest }, null, 2), 'utf8');
console.log(`已按题号拆分 ${manifest.length} 条结果：${outputDir}`);
