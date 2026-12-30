'use strict';
/** 로그와 코드에 섞인 비밀번호나 토큰을 가린다. 화면과 모델에 넘기기 전에 거친다. */
const RULES = [
  [/((?:pass(?:word|wd)?|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential|비밀번호)[\w-]*["']?\s*[:=]\s*["']?)(?!\s|null\b|true\b|false\b|undefined\b|process\.|os\.|\$\{|<)[^\s"',;&)}]{4,}/gi, '$1***'],
  [/\b(Bearer|Basic|token)\s+[\w.~+/=-]{12,}/gi, '$1 ***'],
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:)[^\s@/]+@/gi, '$1***@'],
  [/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g, '***'],
  [/\b(?:gh[pousr]_|github_pat_|glpat-|ptr_|sk-|xox[abprs]-|AKIA)[\w/+=-]{10,}/g, '***'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '***'],
];
const mask = (text) => RULES.reduce((out, [find, put]) => out.replace(find, put), String(text || ''));

module.exports = { mask };
