/**
 * Git's repository-local environment variables (`git rev-parse --local-env-vars`). Git exports
 * GIT_DIR and others to hooks and aliases; a git call that inherited them would act on that
 * repository instead of the one in its cwd (a pre-push hook in a worktree once let the e2e
 * fixtures set core.bare on the pushing repo).
 */
export const GIT_LOCAL_ENV_VARS = [
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_CONFIG",
	"GIT_CONFIG_PARAMETERS",
	"GIT_CONFIG_COUNT",
	"GIT_OBJECT_DIRECTORY",
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_IMPLICIT_WORK_TREE",
	"GIT_GRAFT_FILE",
	"GIT_INDEX_FILE",
	"GIT_NO_REPLACE_OBJECTS",
	"GIT_REPLACE_REF_BASE",
	"GIT_PREFIX",
	"GIT_SHALLOW_FILE",
	"GIT_COMMON_DIR",
] as const;

/** `base` without git's repository-local variables: the environment for every git call. */
export function gitEnv(
	base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
	const env = { ...base };
	for (const name of GIT_LOCAL_ENV_VARS) delete env[name];
	return env;
}
