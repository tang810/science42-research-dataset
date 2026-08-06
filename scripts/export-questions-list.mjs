import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { QUESTIONS } from '../shared/questions.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputPath = path.join(root, '150个研究问题清单.md');
const lines = [
  '# 150 个 AdvancedResearch 研究问题',
  '',
  `生成规则：30 个关键词主题 × 5 个研究视角，共 ${QUESTIONS.length} 条。`,
  '',
];

for (const question of QUESTIONS) {
  lines.push(`## ${question.id}`);
  lines.push('');
  lines.push(`- 分类：${question.category}`);
  lines.push(`- 关键词：${question.topic}`);
  lines.push(`- 研究方向：${question.domain}`);
  lines.push('');
  lines.push(question.prompt);
  lines.push('');
}

await fs.writeFile(outputPath, `${lines.join('\n')}\n`, 'utf8');
console.log(`已导出 ${QUESTIONS.length} 条问题：${outputPath}`);
