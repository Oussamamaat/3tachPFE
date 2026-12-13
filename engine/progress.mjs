// Where the running job is, for the side bar. One long job runs at a time (job() in api.mjs), so one value is enough.
let at = null;
export const progress = () => at;
export const report = (step, done = 0, total = 0) => { at = { step, done, total }; };
export const clearProgress = () => { at = null; };
