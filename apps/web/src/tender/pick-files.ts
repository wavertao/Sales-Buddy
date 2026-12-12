// 招标文件选择：文件、整个文件夹（webkitdirectory）和拖拽（文件 / 文件夹）统一成 { file, path }。
// path 是相对路径（如「RFP包/Appendix B/Form 1.docx」），上传时作为 multipart 文件名，后端据此保留目录结构。
export type Picked = { file: File; path: string };

/** 和后端 multer 限制保持一致：最多 60 个文件、单个 120MB */
export const MAX_FILES = 60;
export const MAX_FILE_BYTES = 120 * 1024 * 1024;

const JUNK = /^(\.DS_Store|Thumbs\.db|desktop\.ini|\._.*|~\$.*|\..*)$/i;
const isJunk = (path: string) => path.split('/').some(seg => JUNK.test(seg) || seg === '__MACOSX');

export function fromInput(list: FileList | null): Picked[] {
  return Array.from(list || []).map(file => ({ file, path: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name }));
}

/** 拖进来的东西：文件夹会递归展开（浏览器每次 readEntries 最多返回 100 条，要循环读完） */
export async function fromDrop(dt: DataTransfer): Promise<Picked[]> {
  const entries = Array.from(dt.items || []).map(i => i.kind === 'file' ? i.webkitGetAsEntry?.() : null).filter((e): e is FileSystemEntry => !!e);
  if (!entries.length) return Array.from(dt.files || []).map(file => ({ file, path: file.name }));
  const out: Picked[] = [];
  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    const path = prefix + entry.name;
    if (entry.isFile) {
      const file = await new Promise<File>((ok, fail) => (entry as FileSystemFileEntry).file(ok, fail));
      out.push({ file, path });
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((ok, fail) => reader.readEntries(ok, fail));
        if (!batch.length) break;
        for (const child of batch) await walk(child, path + '/');
      }
    }
  };
  for (const e of entries) await walk(e, '');
  return out;
}

/** 去掉系统隐藏文件，检查数量和大小；有问题返回提示文字 */
export function checkPicked(list: Picked[]): { files: Picked[]; error?: string; skipped: number } {
  const files = list.filter(p => !isJunk(p.path) && p.file.size > 0);
  const skipped = list.length - files.length;
  if (!files.length) return { files, skipped, error: '没有可上传的文件（文件夹是空的，或只有系统隐藏文件）' };
  if (files.length > MAX_FILES) return { files, skipped, error: `一次最多上传 ${MAX_FILES} 个文件，这个文件夹有 ${files.length} 个。可以先删掉无关文件，或打成 ZIP 再传` };
  const big = files.find(p => p.file.size > MAX_FILE_BYTES);
  if (big) return { files, skipped, error: `「${big.path}」超过 120MB，传不上去` };
  return { files, skipped };
}

/** 包名：文件夹取顶层目录名，单个/多个散文件取第一个文件名 */
export function packageName(list: Picked[]): string {
  const top = list[0]?.path.includes('/') ? list[0].path.split('/')[0] : '';
  return top || list[0]?.file.name || '';
}
