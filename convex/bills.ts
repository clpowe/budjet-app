import { mutation, query } from "./_generated/server";
import * as accountFns from "./lib/bills/account";
import * as changeFns from "./lib/bills/change";
import * as obligationsFns from "./lib/bills/obligations";
import * as paydaysFns from "./lib/bills/paydays";
import * as postedFns from "./lib/bills/posted";
import * as undoFns from "./lib/bills/undo";
import * as viewsFns from "./lib/bills/views";

// Registration only, so the `api.bills.*` paths stay put. Logic is in `lib/bills/`.

export const view = query(viewsFns.view);
export const checkpointReview = query(viewsFns.checkpointReview);
export const openAccount = mutation(accountFns.openAccount);
export const correctBalance = mutation(accountFns.correctBalance);
export const change = mutation(changeFns.change);
export const settlePending = mutation(postedFns.settlePending);
export const preferences = mutation(accountFns.preferences);
export const planPayday = mutation(paydaysFns.planPayday);
export const updatePayday = mutation(paydaysFns.updatePayday);
export const revisePosted = mutation(postedFns.revisePosted);
export const obligations = query(obligationsFns.obligations);
export const resolveObligations = mutation(obligationsFns.resolveObligations);
export const undoPreview = query(undoFns.undoPreview);
export const undoObligation = mutation(undoFns.undoObligation);
