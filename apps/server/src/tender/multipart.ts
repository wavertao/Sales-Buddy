import type { RequestHandler } from 'express';
import multer from 'multer';
import { AppError } from '../../../../packages/contracts/index.ts';

const upload = multer({ storage: multer.memoryStorage(), preservePath: true, limits: { fileSize: 120 * 1024 * 1024 + 1, files: 60, fields: 4 } });
const uploadTenderFiles = upload.array('files', 60);
export const tenderUpload: RequestHandler = (req, res, next) => {
  uploadTenderFiles(req, res, (error: unknown) => {
    if (!(error instanceof multer.MulterError)) return next(error);
    if (error.code === 'LIMIT_FILE_SIZE') return next(new AppError('INVALID_ARGUMENT', '单个文件超过 120 MB', 413));
    if (error.code === 'LIMIT_FILE_COUNT') return next(new AppError('INVALID_ARGUMENT', '最多上传 60 个文件', 413));
    return next(new AppError('INVALID_ARGUMENT', '上传表单超出限制或包含意外字段', 400));
  });
};
