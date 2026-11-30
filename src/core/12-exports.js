  // ------------------------------------------------------------ test helper
  async function selfTest(engine) {
    const t0 = Date.now();
    const out = await translate("Supply chain finance improves working capital efficiency.", engine, { fresh: true });
    return engineLabel(engine) + " ✓ " + ((Date.now() - t0) / 1000).toFixed(1) + "s → " + out;
  }
  function describeSetup() {
    ensureTokens();
    const mcp = mcpURL();
    const tok = (pref("mcpToken") || "").trim();
    const hdr = tok ? ' --header "Authorization: Bearer ' + tok + '"' : "";
    return {
      codex: resolveTool("codex"), claude: resolveTool("claude"), pdf2zh: resolveTool("pdf2zh"),
      gemini: geminiChannel() === "api" ? "API Key（" + geminiModel() + "）"
        : geminiChannel() === "agy" ? "Antigravity CLI " + resolveTool("agy") + "（" + agyModel() + "）"
          : resolveTool("gemini"),
      deepseek: secret("deepseekApiKey") ? "API Key（" + deepseekModel() + "）" : "",
      openai: openaiConfigured() ? openaiLabel() + "（" + openaiModel() + " @ " + openaiBase() + "）" : "",
      bridge: bridgeBaseURL(), mcp,
      claudeMcpCmd: "claude mcp add --scope user --transport http zotero-library " + mcp + hdr,
      codexMcpCmd: "codex mcp add zotero-library --url " + mcp,
    };
  }

  return {
    // runtime
    ensureTokens, registerEndpoints, unregisterEndpoints, buildPopup, buildToolbar, attachAllReaders,
    detachAllReaders, translate, translateDocument, relayoutDocument, runningDocJobs, cancelDocJobs, killAllProcesses, saveToNote, selfTest, describeSetup,
    setupEnvironment, checkEnvironment, findPython, IS_WIN,
    checkForUpdate, installUpdate, startUpdateTimer, stopUpdateTimer, stopCodexServer: () => stopCodexServer(), version: env.version,
    getSecret: secret, setSecret, migrateSecrets, listApiModels, tr, uiLang, localizeTree, diagnostics,
    summarizePaper, translateAllAnnotations, startAnnotationTranslation, stopAnnotationTranslation,
    translateMetadata, suggestTerms, registerTitleColumn, unregisterTitleColumn, detectEngines, registerItemPane, unregisterItemPane,
    resolveTool, ENGINES, LAYOUTS, OPENAI_PRESETS, engineLabel, docLayout, listCodexModels, detectCodexAccounts, codexAccounts, loginCodexAccount, cancelCodexLogin, removeCodexAccount,
    // exported for tests
    _t: {
      parseGlossary, glossaryForText, glossaryToCSV, translatorSystemPrompt, cleanSelection,
      parseGoogleResponse, chunkText, buildCodexArgs, buildClaudeArgs, buildGeminiArgs, parseGeminiResponse,
      splitMessages, pickEngineFromModel, handleChatRequest, handleTranslateRequest, handleMcpRequest,
      parseBatchResult, batchSystemPrompt, parseVisionResult, visionPrompt, translateSegment, runBatch, mcpDispatch, pdf2zhArgs,
      noteBlockHTML, cmdUnsafeArg, memoKey, memo, paraVisionPrompt, qaNoteBlockHTML, splitMath, looksMathy, renderAnswer, katex, buildQAPrompt, qaSystemPrompt, pageTextOf, qaEngine, runWithFlagFallback, decodeOutput, buildDeepSeekBody, parseDeepSeekResponse, deepseekErrorText, proxyEnvFromInfo, aiProxyEnv, netHint, isProxyFailure, friendlyError, cmpVersion, latestUpdate, fetchUpdateManifest, UPDATE_SOURCES, headerValue, formatProgress, fmtDuration,
      parseModelList, cliTimeoutMs, LONG_TASK_MS, isVersoNoteTitle, paneItem, isSingleWord, parseDictionary, lookupWord, parseGoogleDict, wordPrompt, translateWord, parseSenses, cardFontSize, prefersDark, claudeStreamParser, callClaude, docSlot, docSlotDone, docQueueLength: () => docQueue.length, titleFromExtra, extraWithTitle, translateItemMetadata, termPrompt, parseTermList, mergeGlossary, summaryPrompt, markdownToNoteHTML, clipPaperText, annotationNeedsTranslation, fillAnnotation, redact, log: LOG, recentErrors: () => recentErrors.slice(), buildChatBody, parseOpenAIResponse, openaiErrorText, isLocalURL, callOpenAI, openaiLabel, codexMcpServerNames, createRpc, codexTurnTracker, codexTurn, callCodex, codexProfilesFrom, accountFolderName, codexOrder, codexModelActive, codexStallMs, secret, setSecret, migrateSecrets, normalizePlaceholders, placeholdersIntact, isFormulaDense, isReferenceLike, isFragment, segmentGuard,
      findParagraph, paragraphContinuation, joinParagraphParts, isTranslationTitle, engineFromTitle, docStats, docLayout,
      attached: () => [...attachedWins.keys()].map((w) => { try { return w.location.href.slice(0, 80); } catch (e) { return "?"; } }),
      isAttached: (w) => attachedWins.has(w),
    },
  };
}
