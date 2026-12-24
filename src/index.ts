
import {
    inspectWorkspace
} from "./core/checkpoint/workspace.js";

const state = inspectWorkspace(process.cwd());

console.log("RECLAIM Workspace Inspector");
console.log("Repository:", state.root);
console.log("Branch:", state.branch ?? "Detached HEAD");
console.log("HEAD:", state.headCommit);
console.log("Clean:", state.isClean);
console.log("Changes:", state.changes.length);

console.table(state.changes);
