import type { EnvironmentId, EnvironmentApi } from "@t3tools/contracts";

import { interfaceUnoCloud } from "./account/unoAccount";
import type { WsRpcClient } from "./rpc/wsRpcClient";
import { readEnvironmentConnection } from "./environments/runtime";

const environmentApiOverridesForTests = new Map<EnvironmentId, EnvironmentApi>();

export function createEnvironmentApi(rpcClient: WsRpcClient): EnvironmentApi {
  return {
    media: {
      describeVideo: (input) => rpcClient.server.describeVideo(input),
    },
    terminal: {
      open: (input) => rpcClient.terminal.open(input as never),
      write: (input) => rpcClient.terminal.write(input as never),
      resize: (input) => rpcClient.terminal.resize(input as never),
      clear: (input) => rpcClient.terminal.clear(input as never),
      restart: (input) => rpcClient.terminal.restart(input as never),
      close: (input) => rpcClient.terminal.close(input as never),
      onEvent: (callback) => rpcClient.terminal.onEvent(callback),
    },
    projects: {
      searchEntries: rpcClient.projects.searchEntries,
      writeFile: rpcClient.projects.writeFile,
    },
    skills: {
      status: rpcClient.skills.status,
      install: rpcClient.skills.install,
      remove: rpcClient.skills.remove,
      scan: rpcClient.skills.scan,
      uploadChunk: rpcClient.skills.uploadChunk,
      stage: rpcClient.skills.stage,
      add: rpcClient.skills.add,
      setEnabled: rpcClient.skills.setEnabled,
      setPluginEnabled: rpcClient.skills.setPluginEnabled,
    },
    filesystem: {
      browse: rpcClient.filesystem.browse,
      readFile: rpcClient.filesystem.readFile,
      watchFile: (input, callback, options) =>
        rpcClient.filesystem.watchFile(input, callback, options),
    },
    sourceControl: {
      lookupRepository: rpcClient.sourceControl.lookupRepository,
      cloneRepository: rpcClient.sourceControl.cloneRepository,
      publishRepository: rpcClient.sourceControl.publishRepository,
    },
    vcs: {
      pull: rpcClient.vcs.pull,
      refreshStatus: rpcClient.vcs.refreshStatus,
      onStatus: (input, callback, options) => rpcClient.vcs.onStatus(input, callback, options),
      listRefs: rpcClient.vcs.listRefs,
      createWorktree: rpcClient.vcs.createWorktree,
      removeWorktree: rpcClient.vcs.removeWorktree,
      createRef: rpcClient.vcs.createRef,
      switchRef: rpcClient.vcs.switchRef,
      init: rpcClient.vcs.init,
    },
    git: {
      resolvePullRequest: rpcClient.git.resolvePullRequest,
      preparePullRequestThread: rpcClient.git.preparePullRequestThread,
    },
    pullRequests: rpcClient.pullRequests,
    threadContinue: {
      inspect: rpcClient.threadContinue.inspect,
      snapshot: rpcClient.threadContinue.snapshot,
      readChunk: rpcClient.threadContinue.readChunk,
      writeChunk: rpcClient.threadContinue.writeChunk,
      land: rpcClient.threadContinue.land,
      discard: rpcClient.threadContinue.discard,
      complete: rpcClient.threadContinue.complete,
    },
    orchestration: {
      dispatchCommand: rpcClient.orchestration.dispatchCommand,
      getTurnDiff: rpcClient.orchestration.getTurnDiff,
      regenerateThreadTitle: rpcClient.orchestration.regenerateThreadTitle,
      getThreadTranscript: rpcClient.orchestration.getThreadTranscript,
      searchThreads: rpcClient.orchestration.searchThreads,
      findInThread: rpcClient.orchestration.findInThread,
      setThreadGoal: rpcClient.orchestration.setThreadGoal,
      stopThreadGoal: rpcClient.orchestration.stopThreadGoal,
      getFullThreadDiff: rpcClient.orchestration.getFullThreadDiff,
      subscribeShell: (callback, options) =>
        rpcClient.orchestration.subscribeShell(callback, options),
      subscribeThread: (input, callback, options) =>
        rpcClient.orchestration.subscribeThread(input, callback, options),
      subscribePromptSuggestion: (input, callback) =>
        rpcClient.orchestration.subscribePromptSuggestion(input, callback),
    },
    browser: {
      subscribeBridge: (callback, options) => rpcClient.browser.subscribeBridge(callback, options),
    },
    browserLive: {
      subscribe: (callback) => rpcClient.browserLive.subscribe(callback),
      subscribeFrames: (input, callback) => rpcClient.browserLive.subscribeFrames(input, callback),
      input: (input) => rpcClient.browserLive.input(input),
      setControl: (input) => rpcClient.browserLive.setControl(input),
      navigate: (input) => rpcClient.browserLive.navigate(input),
      open: (input) => rpcClient.browserLive.open(input),
      close: (input) => rpcClient.browserLive.close(input),
      resize: (input) => rpcClient.browserLive.resize(input),
      copySelection: (input) => rpcClient.browserLive.copySelection(input),
      setProxy: (input) => rpcClient.browserLive.setProxy(input),
      setup: () => rpcClient.browserLive.setup({}),
      evaluate: (input) => rpcClient.browserLive.evaluate(input),
      capture: (input) => rpcClient.browserLive.capture(input),
      listLogins: () => rpcClient.vault.list(),
      fillLogin: (payload) => rpcClient.vault.fill(payload),
    },
    myComputer: {
      status: () => rpcClient.myComputer.status(),
      pair: () => rpcClient.myComputer.pair(),
      pairStatus: rpcClient.myComputer.pairStatus,
      disconnect: (input) => rpcClient.myComputer.disconnect(input).then(() => undefined),
      activity: rpcClient.myComputer.activity,
      importStatus: rpcClient.myComputer.importStatus,
      importScan: rpcClient.myComputer.importScan,
      importStart: rpcClient.myComputer.importStart,
      importDecline: rpcClient.myComputer.importDecline,
      chatHistory: rpcClient.myComputer.chatHistory,
      trust: () => rpcClient.myComputer.trust(),
      setTrust: rpcClient.myComputer.setTrust,
      revokeGrant: rpcClient.myComputer.revokeGrant,
      stopAll: () => rpcClient.myComputer.stopAll(),
      resume: () => rpcClient.myComputer.resume(),
    },
    chatRequests: {
      state: () => rpcClient.chatRequests.state(),
      decide: rpcClient.chatRequests.decide,
      setAllowed: rpcClient.chatRequests.setAllowed,
      revokeTrust: rpcClient.chatRequests.revokeTrust,
    },
    team: {
      state: () => rpcClient.team.state(),
      refresh: () => rpcClient.team.refresh(),
      letAgentAnswer: rpcClient.team.letAgentAnswer,
    },
    computers: {
      state: () => rpcClient.computers.state(),
      setPurpose: rpcClient.computers.setPurpose,
      workStatus: rpcClient.computers.workStatus,
      workScan: rpcClient.computers.workScan,
      bringWork: rpcClient.computers.bringWork,
      openFolder: rpcClient.computers.openFolder,
      continueInCloud: rpcClient.computers.continueInCloud,
    },
    projectSync: {
      status: () => rpcClient.projectSync.status(),
      setEnabled: rpcClient.projectSync.setEnabled,
      syncNow: rpcClient.projectSync.syncNow,
      resolve: rpcClient.projectSync.resolve,
      getHere: rpcClient.projectSync.getHere,
      arrive: rpcClient.projectSync.arrive,
      opened: (input) => rpcClient.projectSync.opened(input).then(() => undefined),
      history: rpcClient.projectSync.history,
      restore: rpcClient.projectSync.restore,
      files: rpcClient.projectSync.files,
      setLocalOnly: rpcClient.projectSync.setLocalOnly,
      introSeen: () => rpcClient.projectSync.introSeen().then(() => undefined),
      answerOld: (input) => rpcClient.projectSync.answerOld(input).then(() => undefined),
      startRepository: (input) =>
        rpcClient.projectSync.startRepository(input).then(() => undefined),
      connectHost: rpcClient.projectSync.connectHost,
      secretsList: rpcClient.projectSync.secretsList,
      secretsSet: rpcClient.projectSync.secretsSet,
      secretsRemove: rpcClient.projectSync.secretsRemove,
      keysLook: rpcClient.projectSync.keysLook,
      keysChoose: rpcClient.projectSync.keysChoose,
      keysForget: rpcClient.projectSync.keysForget,
      envCopy: rpcClient.projectSync.envCopy,
    },
    workspace: {
      getState: () => rpcClient.workspace.getState(),
      rename: rpcClient.workspace.rename,
      syncMachines: rpcClient.workspace.syncMachines,
      updateMachine: rpcClient.workspace.updateMachine,
      removeMachine: rpcClient.workspace.removeMachine,
      getInstructions: rpcClient.workspace.getInstructions,
      setInstructions: rpcClient.workspace.setInstructions,
      applyInstructions: rpcClient.workspace.applyInstructions,
    },
    providerSetup: {
      installStart: rpcClient.providerSetup.installStart,
      installStatus: rpcClient.providerSetup.installStatus,
      authStart: rpcClient.providerSetup.authStart,
      authStatus: rpcClient.providerSetup.authStatus,
      authSubmitCode: rpcClient.providerSetup.authSubmitCode,
      authSignOut: rpcClient.providerSetup.authSignOut,
      authCancel: rpcClient.providerSetup.authCancel,
    },
    customHarness: {
      list: rpcClient.customHarness.list,
      test: rpcClient.customHarness.test,
      setSecret: (input) => rpcClient.customHarness.setSecret(input).then(() => undefined),
      installStart: rpcClient.customHarness.installStart,
      installStatus: rpcClient.customHarness.installStatus,
    },
    // The Uno account belongs to the interface (the signed-in person), not to
    // whichever machine this is: see account/unoAccount.ts. The daemon's own
    // uno.cloud.* RPCs are no longer used by this client.
    unoCloud: interfaceUnoCloud,
    unoComputer: {
      getState: (input) => rpcClient.unoComputer.getState(input),
      metrics: (input) => rpcClient.unoComputer.metrics(input),
      activity: (input) => rpcClient.unoComputer.activity(input),
      apps: (input) => rpcClient.unoComputer.apps(input),
      installApp: rpcClient.unoComputer.installApp,
      installStatus: rpcClient.unoComputer.installStatus,
      removeApp: rpcClient.unoComputer.removeApp,
      setAppAiLimit: rpcClient.unoComputer.setAppAiLimit,
      openApp: rpcClient.unoComputer.openApp,
      appAccess: rpcClient.unoComputer.appAccess,
      shareApp: rpcClient.unoComputer.shareApp,
      unshareApp: rpcClient.unoComputer.unshareApp,
      power: rpcClient.unoComputer.power,
      setEconomy: rpcClient.unoComputer.setEconomy,
      economyPresence: rpcClient.unoComputer.economyPresence,
      machineApps: () => rpcClient.unoComputer.machineApps(),
      appAction: rpcClient.unoComputer.appAction,
      appAiList: () => rpcClient.unoComputer.appAiList(),
      appAiUpdate: rpcClient.unoComputer.appAiUpdate,
      appAiModels: rpcClient.unoComputer.appAiModels,
      appAiSpend: () => rpcClient.unoComputer.appAiSpend(),
      appAiStatus: () => rpcClient.unoComputer.appAiStatus(),
      planLimits: (input) => rpcClient.unoComputer.planLimits(input),
      planResumeCancel: (input) => rpcClient.unoComputer.planResumeCancel(input),
      providerAccountAdd: (input) => rpcClient.unoComputer.providerAccountAdd(input),
      providerAccountRemove: (input) => rpcClient.unoComputer.providerAccountRemove(input),
      workSites: () => rpcClient.unoComputer.workSites(),
      workSiteUnpublish: (input) => rpcClient.unoComputer.workSiteUnpublish(input),
      workSiteAccess: (input) => rpcClient.unoComputer.workSiteAccess(input),
      workSiteSetAccess: (input) => rpcClient.unoComputer.workSiteSetAccess(input),
      localMetrics: () => rpcClient.unoComputer.localMetrics(),
      resizeOptions: (input) => rpcClient.unoComputer.resizeOptions(input),
      resize: rpcClient.unoComputer.resize,
      boost: rpcClient.unoComputer.boost,
      endBoost: (input) => rpcClient.unoComputer.endBoost(input),
      embedCheck: rpcClient.unoComputer.embedCheck,
      resources: () => rpcClient.unoComputer.resources(),
      diskUsage: rpcClient.unoComputer.diskUsage,
      diskClean: rpcClient.unoComputer.diskClean,
      worktreeCleanupStatus: rpcClient.unoComputer.worktreeCleanupStatus,
      worktreeCleanupRun: rpcClient.unoComputer.worktreeCleanupRun,
      resourceAction: rpcClient.unoComputer.resourceAction,
    },
    files: rpcClient.files,
  };
}

export function readEnvironmentApi(environmentId: EnvironmentId): EnvironmentApi | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }

  if (!environmentId) {
    return undefined;
  }

  const overriddenApi = environmentApiOverridesForTests.get(environmentId);
  if (overriddenApi) {
    return overriddenApi;
  }

  const connection = readEnvironmentConnection(environmentId);
  return connection ? createEnvironmentApi(connection.client) : undefined;
}

export function ensureEnvironmentApi(environmentId: EnvironmentId): EnvironmentApi {
  const api = readEnvironmentApi(environmentId);
  if (!api) {
    throw new Error(`Environment API not found for environment ${environmentId}`);
  }
  return api;
}

export function __setEnvironmentApiOverrideForTests(
  environmentId: EnvironmentId,
  api: EnvironmentApi,
): void {
  environmentApiOverridesForTests.set(environmentId, api);
}

export function __resetEnvironmentApiOverridesForTests(): void {
  environmentApiOverridesForTests.clear();
}
