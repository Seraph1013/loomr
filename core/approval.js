const APPROVALS = new Set(["批准", "我批准", "同意", "我同意", "可以", "approve", "approved", "i approve", "yes", "ok"]);
const bare = (body) => String(body ?? "").normalize("NFKC").trim().replace(/^["'`*_“‘]+|["'`*_”’]+$/g, "").replace(/[\s.!。]+$/, "").replace(/\s+/g, " ").toLowerCase();

export const saysApprove = (body) => APPROVALS.has(bare(body));
export const approvesNow = (e) => e.approve === true || saysApprove(e.body);
