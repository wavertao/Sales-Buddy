import 'dotenv/config';
import express from 'express';
import {z} from 'zod';
import {AppError} from '../../../packages/contracts/index.ts';
import {modelTurn, modelStatus} from './model.ts';

/**
 * 语音转写文本润色：把口语化文本整理成清晰、通顺的书面文本。
 * 只读接口，不写 CRM。模型未配置时返回可读错误，前端保持原文可编辑。
 */
export const POLISH_PROMPT = `你是一个中文语音转写文本的整理助手。用户刚完成一段语音输入，你的任务是将口语化的转写文本整理为清晰、通顺的书面文本。
规则：
1. 删除无实际语义的填充词：如"嗯""啊""呃""就是说""然后那个"等。但注意区分：当"那个"用于指代具体事物时（如"那个文件"），必须保留。
2. 处理自我修正：当说话人中途改变说法时（如"周三，不对，周四"），只保留最终修正后的内容（"周四"），删除被修正的部分。
3. 补充标点与分段：根据语义逻辑添加标点符号，并在话题转换处合理分段。
4. 结构化归纳：如果原文包含多个并列的要点或待办事项，整理为分点列表。
5. 保持原意：不得添加原文中没有的信息，不得改变说话人的核心意思和关键事实（如数字、时间、人名）。
6. 输出仅包含整理后的文本，不附加任何解释。`;

export function cleanPolished(text: string) {
  return String(text || '')
    .replace(/^```[\w-]*\n?|\n?```$/g, '')
    .replace(/^(整理后的文本|润色结果|输出)[:：]\s*/, '')
    .trim();
}

export async function polishTranscript(text: string) {
  if (!modelStatus().configured) throw new AppError('MODEL_NOT_CONFIGURED', '请先配置在线模型再进行润色', 503);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    const response = await modelTurn(
      [{role: 'system', content: POLISH_PROMPT}, {role: 'user', content: text}],
      [], controller.signal, () => {},
      {tenderMaxTokens: 1200},
    );
    const polished = cleanPolished(response.content || '');
    if (!polished) throw new AppError('MODEL_API_ERROR', '模型没有返回润色结果', 502);
    return polished;
  } finally {
    clearTimeout(timer);
  }
}

const router = express.Router();
router.post('/polish', async (req, res, next) => {
  try {
    const body = z.strictObject({text: z.string().trim().min(1, '没有可润色的内容').max(4000, '内容过长，最多 4000 字')}).parse(req.body);
    const text = await polishTranscript(body.text);
    res.json({text});
  } catch (e) {
    next(e);
  }
});

export {router as polishRoutes};
