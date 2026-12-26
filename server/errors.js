export class ApiError extends Error { constructor(status, code, ar, en, extra) { super(code); Object.assign(this, { status, code, ar, en: en || ar, extra }); } }
export const bad = (code, ar, en, extra) => new ApiError(400, code, ar, en, extra);
export const conflict = (code, ar, en, extra) => new ApiError(409, code, ar, en, extra);
export const denied = (ar = 'ما عندك صلاحية لهذا الإجراء', en = 'You do not have permission for this action') => new ApiError(403, 'FORBIDDEN', ar, en);
export const notFound = (ar = 'غير موجود', en = 'Not found') => new ApiError(404, 'NOT_FOUND', ar, en);
