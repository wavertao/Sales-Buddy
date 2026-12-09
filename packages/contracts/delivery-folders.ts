import type { DeliveryTask } from './bid-delivery.ts';

/**
 * 文件目录规则：「文件」页和「分类打包归档」ZIP 共用一套，由交付物清单推出来，不手工建。
 *
 *   招标文件/R1 首轮/…              招标原件、修订、澄清答复
 *   投标文件/R1 首轮/{交付物名}/     每轮一整套，方便按轮递交；不分标侧、不加编号
 *   澄清与偏差/                      澄清清单、偏差表、客户答复
 *   会议纪要/
 *   其他/                            手动建的文件夹
 *
 * 招标文件里约定了递交目录（如 Appendix B - Returnable Schedules/B.13 HSE）或文件名时，优先用客户的约定：
 * 交付物上的 customerFolder / customerFileName 由后端解析时填（013）。
 */
export const FOLDER_ROOTS = ['招标文件', '投标文件', '澄清与偏差', '会议纪要', '其他'] as const;
export type FolderRoot = typeof FOLDER_ROOTS[number];

const CN = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
export const defaultRoundName = (n: number) => (n <= 1 ? '首轮' : '第' + (n <= 10 ? CN[n] : n) + '轮');
/** 轮次文件夹：R2 第二轮；轮次改过名就用新名字 */
export const roundFolder = (no = 1, name?: string) => `R${no} ${safeName(name?.trim() || defaultRoundName(no))}`;

/** 文件名、文件夹名里不能出现的字符替换掉 */
export function safeName(name: string) {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+|[. ]+$/g, '').trim().slice(0, 140) || '未命名';
}

/** 文件登记和解析出的招标原件沿用同一组栏目。 */
export function bidDocumentFolders(category: string, round: string, sourcePath?: string): string[] {
  if (sourcePath || /^(招标|标书原件)/.test(category)) {
    const nested = (sourcePath ?? '').split(/[\\/]/).slice(0, -1).filter(Boolean).map(safeName);
    return ['招标文件', round, ...nested];
  }
  if (category.startsWith('会议')) return ['会议纪要'];
  if (category.startsWith('澄清') || category.startsWith('偏差')) return ['澄清与偏差'];
  if (category === '其他') return ['其他'];
  return ['投标文件', round];
}

/** 交付物在客户约定之外的名称：应交材料 → 标题；去掉「DC侧 / AC侧」前缀和「交付材料」后缀 */
export function deliverableTitle(task: Pick<DeliveryTask, 'output' | 'title'>) {
  const raw = (task.output || task.title || '').trim();
  return raw.replace(/^(AC|DC)\s*侧\s*/i, '').replace(/交付材料$/, '').trim() || raw;
}

/** 招标、会议、澄清阶段的常规材料放到对应根目录。 */
const STAGE_ROOT: Record<string, FolderRoot> = { release: '招标文件', 'stage-3': '会议纪要', atb: '会议纪要', 'stage-4': '澄清与偏差' };

export type FolderTask = Pick<DeliveryTask, 'output' | 'title' | 'roundNo' | 'tenderDerived' | 'customerFolder' | 'customerFileName'>;
/** 一个交付物的目录（不含文件名） */
export function deliverableFolders(stageKey: string, task: FolderTask, roundName?: (no: number) => string | undefined): string[] {
  const no = task.roundNo || 1;
  const round = roundFolder(no, roundName?.(no));
  const custom = task.customerFolder?.split('/').map((s) => s.trim()).filter(Boolean).map(safeName);
  const root = task.tenderDerived || custom?.length || task.customerFileName?.trim() ? undefined : STAGE_ROOT[stageKey];
  if (root === '招标文件') return [root, round];
  if (root) return [root];
  return ['投标文件', round, ...(custom?.length ? custom : [safeName(deliverableTitle(task))])];
}

/** 归档文件名：客户约定了文件名就用约定的（扩展名跟上传文件走），否则保留上传时的文件名 */
export function deliverableFileName(task: Pick<DeliveryTask, 'filename'> & { customerFileName?: string }) {
  const original = safeName(task.filename || '文件');
  const want = task.customerFileName?.trim();
  if (!want) return original;
  const ext = (n: string) => (n.lastIndexOf('.') > 0 ? n.slice(n.lastIndexOf('.')) : '');
  const base = ext(want) ? want.slice(0, -ext(want).length) : want;
  return safeName(base + (ext(original) || ext(want)));
}
