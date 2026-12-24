import { internalMutation, internalQuery, mutation, query } from "./_generated/server";
import * as reviewFns from "./lib/migration/review";
import * as rolloutFns from "./lib/migration/rollout";
import * as runnerFns from "./lib/migration/runner";

// Registration only, so the `billMigration.*` paths stay put. Logic is in `lib/migration/`.

export const startMigration = internalMutation(runnerFns.startMigration);
export const runMigrationBatch = internalMutation(runnerFns.runMigrationBatch);
export const verifyMigration = internalMutation(runnerFns.verifyMigration);
export const activateRollout = internalMutation(rolloutFns.activateRollout);
export const pauseRollout = internalMutation(rolloutFns.pauseRollout);
export const resumeRollout = internalMutation(rolloutFns.resumeRollout);
export const rollbackRollout = internalMutation(rolloutFns.rollbackRollout);
export const getRolloutStatusInternal = internalQuery(rolloutFns.getRolloutStatusInternal);
export const getMigrationStatus = query(reviewFns.getMigrationStatus);
export const listProvisionalItems = query(reviewFns.listProvisionalItems);
export const submitProvisionalReview = mutation(reviewFns.submitProvisionalReview);
