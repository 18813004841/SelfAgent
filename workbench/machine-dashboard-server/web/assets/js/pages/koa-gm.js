import {createPageScope} from "../shared/page-scope.js";
import {mountExpert} from "./k1-gm.js";

let scope;

export function mount(root, query, {userId} = {}) {
  scope = createPageScope();
  mountExpert(root, scope, userId);
}

export function unmount() {
  scope?.dispose();
  scope = undefined;
}
