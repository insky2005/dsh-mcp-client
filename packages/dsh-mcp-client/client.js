window.__ModuleLoader__.load({
  id: '@insky2005/dsh-mcp-client',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useState } = React

    const NS = 'mcpConnectorSettings'
    const ROW_KEY = '@insky2005/dsh-mcp-client#insky2005-dsh-mcp-client'
    const PANEL_ID = 'mcp-connector'
    const SERVER_ADMIN_PATH = '/dsh-mcp-client/admin/servers'
    const NAME_RE = /^[A-Za-z0-9_-]{1,32}$/
    const TEMPLATE_RE = /\$\{credential:[A-Za-z_][A-Za-z0-9_]*\}/

    const DEFAULTS = {
      toolCallTimeoutMs: 60000,
      elicitationTimeoutMs: 300000,
      elicitationQuestionTimeoutMs: 60000,
      reconnectInitialDelayMs: 500,
      reconnectMaxDelayMs: 30000,
      reconnectMaxAttempts: 10,
      oauthRequestTimeoutMs: 10000,
      oauthAuthorizationTimeoutMs: 600000,
    }

    const zh = {
      summary: '查看 MCP 服务器状态与 tools，并管理服务器。',
      title: 'MCP 服务器',
      description: '查看 MCP 服务器的连接状态和 tools，重连或授权，也可以添加、编辑或移除 server。',
      sidebarLabel: 'MCP 连接器',
      pageTitle: 'MCP Connector',
      pageDescription: '管理 MCP 服务器，查看连接状态和 tools，并执行重连或授权。',
      add: '添加服务器',
      count: '已配置 {count} 台服务器',
      emptyTitle: '还没有配置 MCP 服务器。',
      emptyHint: '添加一台服务器，选择 stdio 或 Streamable HTTP 连接。',
      loading: '正在读取插件配置…',
      unavailable: '无法读取 MCP 服务器配置。请刷新页面，或确认插件已启用。',
      readOnly: '当前配置为只读，不能保存更改。',
      edit: '编辑',
      remove: '移除',
      viewTools: '查看 tools',
      hideTools: '收起 tools',
      toolsTitle: '已注册的 tools',
      toolsEmpty: '当前没有注册的 tools。',
      statusConnected: '已连接',
      statusConnecting: '连接中',
      statusReconnecting: '重连中（第 {attempt}/{maxAttempts} 次）',
      statusAuthorizing: '等待授权',
      statusFailed: '连接失败',
      statusConflict: '冲突',
      statusDisabled: '已停用',
      toolsCount: '{count} 个 tools',
      toolsEnabledSummary: '已启用 {enabled} / {total} 个 tools',
      serverEnabled: '已启用',
      serverDisabled: '已停用',
      enableServer: '启用服务器',
      disableServer: '停用服务器',
      serverEnabledNotice: '已启用 {name}，正在重新连接。',
      serverDisabledNotice: '已停用 {name}，连接和 tools 已卸载。',
      toolEnable: '启用 tool',
      toolDisable: '停用 tool',
      toolEnabled: '已启用',
      toolDisabled: '已停用',
      toolDetails: '详情',
      hideToolDetails: '收起详情',
      toolTimeout: '调用超时',
      taskSupport: 'Task 支持',
      taskSupportRequired: '必需 (required)',
      taskSupportOptional: '可选 (optional)',
      taskSupportForbidden: '不支持 (forbidden)',
      taskSupportUnspecified: '未声明',
      inputSchema: '参数结构（input schema）',
      inputSchemaEmpty: '无参数结构。',
      copyToolName: '复制 tool 名',
      copiedToolName: '已复制',
      copyFailed: '复制失败，请手动选择 tool 名。',
      importExport: '导入 / 导出',
      exportConfig: '导出配置',
      importConfig: '导入配置',
      transferExportTitle: '导出配置',
      transferImportTitle: '导入配置',
      exportHint: '导出为通用 mcp.json 的 mcpServers 格式；DSH 扩展字段保存在 x-dsh 中，重新导入不会丢失。',
      exportFormat: '导出格式',
      importHint: '粘贴 mcp.json、VS Code servers 或 DSH JSON/YAML 备份，也可以选择文件。',
      importEmpty: '请粘贴或选择要导入的配置。',
      importPlaceholder: '粘贴 mcpServers / servers 配置…',
      importFormat: '格式',
      importFormatAuto: '自动识别',
      importFile: '选择文件',
      importMode: '导入方式',
      importModeMerge: '合并（同名覆盖，保留其他 server）',
      importModeReplace: '替换全部 servers',
      importModeHint: '替换会移除当前列表里未出现在导入内容中的 server。',
      importSubmit: '解析并导入',
      importBusy: '导入中…',
      importSuccess: '已导入 {count} 个 server。',
      importWarnings: '导入时有 {count} 条提示：',
      importFailed: '导入失败：{error}',
      exportFailed: '导出失败：{error}',
      exportLoading: '正在生成…',
      copyConfig: '复制配置',
      configCopied: '已复制配置',
      copyConfigFailed: '复制失败，请手动选择文本。',
      downloadConfig: '下载',
      close: '关闭',
      fileReadFailed: '读取文件失败：{error}',
      viewResources: '查看 resources',
      hideResources: '收起 resources',
      resourcesTitle: 'Resources',
      resourceTemplatesTitle: 'Resource templates',
      resourcesCount: '{count} 条',
      resourcesLoading: '正在读取 resources…',
      resourcesRefresh: '刷新',
      resourcesError: '读取 resources 失败：{error}',
      resourcesEmpty: '这个 server 没有提供 resources 或 resource templates。',
      resourcesNoResources: '没有固定 URI 的 resources。',
      resourcesNoTemplates: '没有 resource templates。',
      resourcesHint: 'Resources 是可以通过 URI 读取的只读上下文数据；Resource templates 是带参数的 URI 模板。',
      resourcesPanelTitle: 'Resources 和 resource templates',
      viewPrompts: '查看 prompts',
      hidePrompts: '收起 prompts',
      promptsTitle: 'Prompts',
      promptsCount: '{count} 个',
      promptsLoading: '正在读取 prompts…',
      promptsRefresh: '刷新',
      promptsError: '读取 prompts 失败：{error}',
      promptsEmpty: '这个 server 没有提供 prompts。',
      promptsHint: 'Prompts 是用户触发的提示词模板，不会自动进入模型上下文；用 /mcp-connector prompt <server> <prompt> [JSON] 加载。',
      promptArgumentsLabel: '参数：',
      promptArgumentRequired: '必填',
      nextRetry: '下次重试：{time}',
      reconnectButton: '重连',
      reconnectingButton: '重连中…',
      authorizeButton: '授权',
      authorizingButton: '授权中…',
      logoutButton: '退出授权',
      loggingOutButton: '退出中…',
      logoutConfirm: '退出 “{name}” 的 OAuth 授权？',
      logoutHint: '会清除已保存的 token、refresh token 和客户端注册信息，之后可重新授权。',
      logoutConfirmButton: '清除凭据并退出',
      logoutComplete: '已清除 {name} 的 OAuth 凭据。请再次点击“授权”以重新登录。',
      openAuthorizationPage: '打开授权页',
      authorizeHint: '点击“授权”打开浏览器完成授权。',
      reconnected: '已重连 {name}。',
      authorizeComplete: '{name} 授权完成。',
      authorizePending: '已打开 {name} 的授权页，请在浏览器中完成授权。状态会自动更新。',
      actionFailed: '操作失败：{error}',
      actionStale: '配置已更新，请重新查看 server 后再试。',
      removeConfirm: '移除 “{name}”？',
      removeHint: '保存后，这台服务器的连接和工具会被卸载。',
      cancel: '取消',
      save: '保存更改',
      saving: '保存中…',
      saved: '已保存。插件会使用新的配置重新加载连接。',
      saveRejected: 'Host 拒绝了这次修改。请检查字段或查看配置错误。',
      saveFailed: '保存失败：{error}',
      addTitle: '添加服务器',
      editTitle: '编辑服务器',
      name: 'Server 名称',
      nameHint: '1-32 位；可使用字母、数字、_ 和 -。',
      transport: '连接方式',
      transportStdio: 'stdio',
      transportHttp: 'Streamable HTTP',
      command: '命令',
      commandHint: '启动 MCP server 的可执行文件路径或命令。',
      args: '参数',
      argsHint: '每行一个参数。',
      cwd: '工作目录（可选）',
      env: '环境变量',
      envHint: '每行一个 KEY=value；支持 ${credential:NAME}。',
      url: 'URL',
      headers: 'HTTP Headers',
      headersHint: '每行一个 Name: value；支持 ${credential:NAME}。',
      oauthEnable: '启用 OAuth',
      oauthHint: 'OAuth token 保存在 DSH credentials 中；启用时不能配置 Authorization header。',
      oauthScope: 'Scope（可选）',
      oauthClientId: 'Client ID（可选）',
      oauthClientRegistration: '客户端注册方式',
      oauthClientRegistrationHint: 'auto：AS 支持 CIMD 时使用 Client ID Metadata Document，否则 DCR；cimd：只用 CIMD；dcr：只用动态客户端注册。已配置 clientId 时优先使用该预注册客户端。',
      oauthClientMetadataUrl: 'Client Metadata URL（CIMD）',
      oauthClientMetadataUrlHint: '适配层提供的 HTTPS 元数据文档 URL（含非根路径）。文档的 client_id 必须等于该 URL，redirect_uris 需包含回调地址。',
      errOAuthClientMetadataUrl: '请输入带非根路径的 https URL。',
      advanced: '高级设置',
      timeouts: '超时',
      toolCallTimeout: 'Tool call timeout (ms)',
      elicitationTimeout: 'Elicitation timeout (ms)',
      elicitationQuestionTimeout: 'Elicitation 问题超时 (ms)',
      reconnect: '自动重连',
      reconnectEnabled: '启用自动重连',
      reconnectInitialDelay: '初始重试延迟 (ms)',
      reconnectMaxDelay: '最大重试延迟 (ms)',
      reconnectMaxAttempts: '最大重试次数',
      oauthRequestTimeout: 'OAuth 请求超时 (ms)',
      oauthAuthorizationTimeout: 'OAuth 授权超时 (ms)',
      errNameRequired: '请输入 Server 名称。',
      errNamePattern: '名称需为 1-32 位字母、数字、_ 或 -。',
      errNameConflict: '与现有 Server “{name}” 冲突（名称不能只差大小写、- 或 _）。',
      errCommandRequired: '请输入命令。',
      errUrlRequired: '请输入 URL。',
      errUrlInvalid: '请输入有效的 http(s) URL，或使用 ${credential:NAME} 模板。',
      errEnvLine: '环境变量第 {line} 行应为 KEY=value。',
      errHeaderLine: 'Header 第 {line} 行应为 Name: value。',
      errOAuthHeader: '启用 OAuth 时不能设置 Authorization header。',
      errPositiveInt: '请输入正整数。',
      errReconnectOrder: '初始重试延迟不能大于最大重试延迟。',
    }

    const en = {
      summary: 'View MCP server status and tools, and manage servers.',
      title: 'MCP servers',
      description: 'View connection status and tools, reconnect or authorize servers, and add, edit, or remove MCP servers.',
      sidebarLabel: 'MCP Connector',
      pageTitle: 'MCP Connector',
      pageDescription: 'Manage MCP servers, view connection status and tools, and reconnect or authorize servers.',
      add: 'Add server',
      count: 'Configured servers: {count}',
      emptyTitle: 'No MCP servers configured.',
      emptyHint: 'Add one and choose a stdio or Streamable HTTP connection.',
      loading: 'Reading plugin configuration…',
      unavailable: 'Could not load the MCP server configuration. Reload the page or check that the plugin is enabled.',
      readOnly: 'This configuration is read-only. Changes cannot be saved.',
      edit: 'Edit',
      remove: 'Remove',
      viewTools: 'View tools',
      hideTools: 'Hide tools',
      toolsTitle: 'Registered tools',
      toolsEmpty: 'No tools are currently registered.',
      statusConnected: 'Connected',
      statusConnecting: 'Connecting',
      statusReconnecting: 'Reconnecting (attempt {attempt}/{maxAttempts})',
      statusAuthorizing: 'Waiting for authorization',
      statusFailed: 'Connection failed',
      statusConflict: 'Conflict',
      statusDisabled: 'Disabled',
      toolsCount: '{count} tools',
      toolsEnabledSummary: '{enabled} of {total} tools enabled',
      serverEnabled: 'Enabled',
      serverDisabled: 'Disabled',
      enableServer: 'Enable server',
      disableServer: 'Disable server',
      serverEnabledNotice: 'Enabled {name}. Reconnecting.',
      serverDisabledNotice: 'Disabled {name}. Its connection and tools are unloaded.',
      toolEnable: 'Enable tool',
      toolDisable: 'Disable tool',
      toolEnabled: 'Enabled',
      toolDisabled: 'Disabled',
      toolDetails: 'Details',
      hideToolDetails: 'Hide details',
      toolTimeout: 'Call timeout',
      taskSupport: 'Task support',
      taskSupportRequired: 'Required',
      taskSupportOptional: 'Optional',
      taskSupportForbidden: 'Not supported (forbidden)',
      taskSupportUnspecified: 'Not declared',
      inputSchema: 'Input schema (JSON)',
      inputSchemaEmpty: 'No input schema.',
      copyToolName: 'Copy tool name',
      copiedToolName: 'Copied',
      copyFailed: 'Copy failed. Select the tool name manually.',
      importExport: 'Import / Export',
      exportConfig: 'Export config',
      importConfig: 'Import config',
      transferExportTitle: 'Export config',
      transferImportTitle: 'Import config',
      exportHint: 'Exports the workspace-compatible mcp.json mcpServers shape; DSH extensions stay under x-dsh and round-trip on import.',
      exportFormat: 'Export format',
      importHint: 'Paste mcp.json, VS Code servers, or a DSH JSON/YAML backup, or choose a file.',
      importEmpty: 'Paste or choose a configuration to import.',
      importPlaceholder: 'Paste an mcpServers / servers configuration…',
      importFormat: 'Format',
      importFormatAuto: 'Auto detect',
      importFile: 'Choose file',
      importMode: 'Import mode',
      importModeMerge: 'Merge (replace matching names, keep the rest)',
      importModeReplace: 'Replace all servers',
      importModeHint: 'Replace removes current servers that are not present in the imported config.',
      importSubmit: 'Parse and import',
      importBusy: 'Importing…',
      importSuccess: 'Imported {count} server(s).',
      importWarnings: 'Import produced {count} warning(s):',
      importFailed: 'Import failed: {error}',
      exportFailed: 'Export failed: {error}',
      exportLoading: 'Generating…',
      copyConfig: 'Copy config',
      configCopied: 'Config copied',
      copyConfigFailed: 'Copy failed. Select the text manually.',
      downloadConfig: 'Download',
      close: 'Close',
      fileReadFailed: 'Could not read the file: {error}',
      viewResources: 'View resources',
      hideResources: 'Hide resources',
      resourcesTitle: 'Resources',
      resourceTemplatesTitle: 'Resource templates',
      resourcesCount: '{count} item(s)',
      resourcesLoading: 'Loading resources…',
      resourcesRefresh: 'Refresh',
      resourcesError: 'Could not load resources: {error}',
      resourcesEmpty: 'This server exposes no resources or resource templates.',
      resourcesNoResources: 'No fixed-URI resources.',
      resourcesNoTemplates: 'No resource templates.',
      resourcesHint: 'Resources are read-only context data addressed by URI; resource templates are URI patterns with parameters.',
      resourcesPanelTitle: 'Resources and resource templates',
      viewPrompts: 'View prompts',
      hidePrompts: 'Hide prompts',
      promptsTitle: 'Prompts',
      promptsCount: '{count} item(s)',
      promptsLoading: 'Loading prompts…',
      promptsRefresh: 'Refresh',
      promptsError: 'Could not load prompts: {error}',
      promptsEmpty: 'This server exposes no prompts.',
      promptsHint: 'Prompts are user-triggered templates and never enter the model context automatically; load one with /mcp-connector prompt <server> <prompt> [JSON].',
      promptArgumentsLabel: 'Arguments:',
      promptArgumentRequired: 'required',
      nextRetry: 'Next retry: {time}',
      reconnectButton: 'Reconnect',
      reconnectingButton: 'Reconnecting…',
      authorizeButton: 'Authorize',
      authorizingButton: 'Authorizing…',
      logoutButton: 'Sign out',
      loggingOutButton: 'Signing out…',
      logoutConfirm: 'Sign out of OAuth for “{name}”?',
      logoutHint: 'This clears saved tokens, refresh tokens, and client registration. You can authorize again afterwards.',
      logoutConfirmButton: 'Clear credentials and sign out',
      logoutComplete: 'Cleared OAuth credentials for {name}. Click Authorize to sign in again.',
      openAuthorizationPage: 'Open authorization page',
      authorizeHint: 'Click Authorize to open the browser and finish authorization.',
      reconnected: 'Reconnected {name}.',
      authorizeComplete: '{name} authorization complete.',
      authorizePending: 'Opened the authorization page for {name}. Finish in the browser; status updates automatically.',
      actionFailed: 'Action failed: {error}',
      actionStale: 'The configuration changed. Review the server list and try again.',
      removeConfirm: 'Remove “{name}”?',
      removeHint: 'Saving removes this server connection and unloads its tools.',
      cancel: 'Cancel',
      save: 'Save changes',
      saving: 'Saving…',
      saved: 'Saved. The plugin will reload its connections with the new configuration.',
      saveRejected: 'The Host rejected this change. Check the fields or the configuration error.',
      saveFailed: 'Save failed: {error}',
      addTitle: 'Add a server',
      editTitle: 'Edit server',
      name: 'Server name',
      nameHint: '1–32 characters: letters, digits, _ or -.',
      transport: 'Transport',
      transportStdio: 'stdio',
      transportHttp: 'Streamable HTTP',
      command: 'Command',
      commandHint: 'Executable path or command that starts the MCP server.',
      args: 'Arguments',
      argsHint: 'One argument per line.',
      cwd: 'Working directory (optional)',
      env: 'Environment',
      envHint: 'One KEY=value per line; ${credential:NAME} is supported.',
      url: 'URL',
      headers: 'HTTP headers',
      headersHint: 'One Name: value per line; ${credential:NAME} is supported.',
      oauthEnable: 'Use OAuth',
      oauthHint: 'OAuth tokens stay in DSH credentials. Do not set an Authorization header when OAuth is enabled.',
      oauthScope: 'Scope (optional)',
      oauthClientId: 'Client ID (optional)',
      oauthClientRegistration: 'Client registration',
      oauthClientRegistrationHint: 'auto: use a Client ID Metadata Document when the AS advertises CIMD, otherwise DCR; cimd: CIMD only; dcr: Dynamic Client Registration only. A configured clientId takes precedence.',
      oauthClientMetadataUrl: 'Client Metadata URL (CIMD)',
      oauthClientMetadataUrlHint: 'HTTPS metadata document URL supplied by the deployment (non-root path). Its client_id must equal this URL and redirect_uris must include the callback.',
      errOAuthClientMetadataUrl: 'Enter an https URL with a non-root path.',
      advanced: 'Advanced settings',
      timeouts: 'Timeouts',
      toolCallTimeout: 'Tool call timeout (ms)',
      elicitationTimeout: 'Elicitation timeout (ms)',
      elicitationQuestionTimeout: 'Elicitation question timeout (ms)',
      reconnect: 'Automatic reconnect',
      reconnectEnabled: 'Enable automatic reconnect',
      reconnectInitialDelay: 'Initial retry delay (ms)',
      reconnectMaxDelay: 'Maximum retry delay (ms)',
      reconnectMaxAttempts: 'Maximum attempts',
      oauthRequestTimeout: 'OAuth request timeout (ms)',
      oauthAuthorizationTimeout: 'OAuth authorization timeout (ms)',
      errNameRequired: 'Enter a server name.',
      errNamePattern: 'Use 1–32 letters, digits, _ or -.',
      errNameConflict: 'It conflicts with the existing server “{name}” (names may not differ only by case, - or _).',
      errCommandRequired: 'Enter a command.',
      errUrlRequired: 'Enter a URL.',
      errUrlInvalid: 'Enter a valid http(s) URL or a ${credential:NAME} template.',
      errEnvLine: 'Environment line {line} must be KEY=value.',
      errHeaderLine: 'Header line {line} must be Name: value.',
      errOAuthHeader: 'Do not set an Authorization header when OAuth is enabled.',
      errPositiveInt: 'Enter a positive integer.',
      errReconnectOrder: 'The initial retry delay cannot exceed the maximum retry delay.',
    }

    function isRecord(value) {
      return typeof value === 'object' && value !== null && !Array.isArray(value)
    }

    function translate(t, key, params) {
      if (typeof t === 'function') return t(key, params)
      let message = en[key] || key
      if (params !== undefined) {
        for (const [name, value] of Object.entries(params)) {
          message = message.split('{' + name + '}').join(String(value))
        }
      }
      return message
    }

    function readServers(snapshot) {
      const user = snapshot && snapshot.user
      if (isRecord(user) && isRecord(user.servers)) return user.servers
      const value = snapshot && snapshot.value
      if (isRecord(value) && isRecord(value.servers)) return value.servers
      return {}
    }

    function asText(value) {
      return typeof value === 'string' ? value : ''
    }

    function asNumberText(value, fallback) {
      return typeof value === 'number' && Number.isFinite(value) ? String(value) : String(fallback)
    }

    function formatPairs(text, separator) {
      if (!isRecord(text)) return ''
      return Object.entries(text)
        .map(([key, value]) => separator === ':' ? `${key}: ${String(value)}` : `${key}=${String(value)}`)
        .join('\n')
    }

    function parsePairs(text, separator) {
      const value = {}
      const lines = text.split(/\r?\n/)
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index]
        if (line.trim() === '') continue
        const at = line.indexOf(separator)
        if (at <= 0) return { errorLine: index + 1 }
        const key = line.slice(0, at).trim()
        if (key === '') return { errorLine: index + 1 }
        value[key] = line.slice(at + 1).trim()
      }
      return { value }
    }

    async function copyTextToClipboard(text) {
      let copied = false
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard
          && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(text)
          copied = true
        }
      } catch {
        copied = false
      }
      if (!copied && typeof document !== 'undefined' && typeof document.execCommand === 'function') {
        try {
          const input = document.createElement('textarea')
          input.value = text
          input.setAttribute('readonly', '')
          input.style.position = 'fixed'
          input.style.opacity = '0'
          document.body.appendChild(input)
          input.select()
          copied = document.execCommand('copy')
          document.body.removeChild(input)
        } catch {
          copied = false
        }
      }
      return copied
    }

    function downloadTextFile(filename, text, type) {
      if (typeof document === 'undefined' || typeof Blob === 'undefined'
        || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return false
      const url = URL.createObjectURL(new Blob([text], { type }))
      try {
        const link = document.createElement('a')
        link.href = url
        link.download = filename
        document.body.appendChild(link)
        link.click()
        document.body.removeChild(link)
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 0)
      }
      return true
    }

    function toDraft(name, server) {
      const s = isRecord(server) ? server : {}
      const reconnect = isRecord(s.reconnect) ? s.reconnect : {}
      const oauth = isRecord(s.oauth) ? s.oauth : null
      return {
        name,
        transport: s.transport === 'streamable-http' ? 'streamable-http' : 'stdio',
        enabled: s.enabled !== false,
        disabledTools: Array.isArray(s.disabledTools)
          ? s.disabledTools.filter(rawName => typeof rawName === 'string')
          : [],
        command: asText(s.command),
        argsText: Array.isArray(s.args) ? s.args.map(String).join('\n') : '',
        cwd: asText(s.cwd),
        envText: formatPairs(s.env, '='),
        url: asText(s.url),
        headersText: formatPairs(s.headers, ':'),
        oauthEnabled: oauth !== null,
        oauthScope: asText(oauth && oauth.scope),
        oauthClientId: asText(oauth && oauth.clientId),
        oauthClientRegistration: oauth && (oauth.clientRegistration === 'cimd' || oauth.clientRegistration === 'dcr') ? oauth.clientRegistration : 'auto',
        oauthClientMetadataUrl: asText(oauth && oauth.clientMetadataUrl),
        oauthRequestTimeoutMs: asNumberText(oauth && oauth.requestTimeoutMs, DEFAULTS.oauthRequestTimeoutMs),
        oauthAuthorizationTimeoutMs: asNumberText(oauth && oauth.authorizationTimeoutMs, DEFAULTS.oauthAuthorizationTimeoutMs),
        reconnectEnabled: reconnect.enabled !== false,
        reconnectInitialDelayMs: asNumberText(reconnect.initialDelayMs, DEFAULTS.reconnectInitialDelayMs),
        reconnectMaxDelayMs: asNumberText(reconnect.maxDelayMs, DEFAULTS.reconnectMaxDelayMs),
        reconnectMaxAttempts: asNumberText(reconnect.maxAttempts, DEFAULTS.reconnectMaxAttempts),
        toolCallTimeoutMs: asNumberText(s.toolCallTimeoutMs, DEFAULTS.toolCallTimeoutMs),
        elicitationTimeoutMs: asNumberText(s.elicitationTimeoutMs, DEFAULTS.elicitationTimeoutMs),
        elicitationQuestionTimeoutMs: asNumberText(s.elicitationQuestionTimeoutMs, DEFAULTS.elicitationQuestionTimeoutMs),
      }
    }

    function newDraft() {
      return toDraft('', null)
    }

    function canonicalName(name) {
      return name.toLowerCase().replace(/[-_]/g, '')
    }

    function parsePositiveInteger(text) {
      const value = String(text).trim()
      if (!/^\d+$/.test(value)) return undefined
      const number = Number(value)
      return Number.isSafeInteger(number) && number > 0 ? number : undefined
    }

    function validateAndBuild(draft, originalName, servers, t) {
      const errors = {}
      const name = draft.name.trim()
      if (name === '') {
        errors.name = translate(t, 'errNameRequired')
      } else if (!NAME_RE.test(name)) {
        errors.name = translate(t, 'errNamePattern')
      } else {
        const canonical = canonicalName(name)
        const conflict = Object.keys(servers).find(key =>
          key !== originalName && canonicalName(key) === canonical)
        if (conflict !== undefined) errors.name = translate(t, 'errNameConflict', { name: conflict })
      }

      const isHttp = draft.transport === 'streamable-http'
      let args = []
      let env = {}
      let headers = {}

      if (!isHttp) {
        if (draft.command.trim() === '') errors.command = translate(t, 'errCommandRequired')
        args = draft.argsText.split(/\r?\n/).filter(line => line.trim() !== '')
        const envResult = parsePairs(draft.envText, '=')
        if (envResult.errorLine !== undefined) {
          errors.env = translate(t, 'errEnvLine', { line: envResult.errorLine })
        } else {
          env = envResult.value
        }
      } else {
        const url = draft.url.trim()
        if (url === '') {
          errors.url = translate(t, 'errUrlRequired')
        } else if (!TEMPLATE_RE.test(url)) {
          try {
            const parsed = new URL(url)
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
              errors.url = translate(t, 'errUrlInvalid')
            }
          } catch {
            errors.url = translate(t, 'errUrlInvalid')
          }
        }
        const headersResult = parsePairs(draft.headersText, ':')
        if (headersResult.errorLine !== undefined) {
          errors.headers = translate(t, 'errHeaderLine', { line: headersResult.errorLine })
        } else {
          headers = headersResult.value
        }
      }

      const readPositive = (text, field) => {
        const number = parsePositiveInteger(text)
        if (number === undefined) {
          errors[field] = translate(t, 'errPositiveInt')
          return undefined
        }
        return number
      }

      const toolCallTimeoutMs = readPositive(draft.toolCallTimeoutMs, 'toolCallTimeoutMs')
      const elicitationTimeoutMs = readPositive(draft.elicitationTimeoutMs, 'elicitationTimeoutMs')
      const elicitationQuestionTimeoutMs = readPositive(draft.elicitationQuestionTimeoutMs, 'elicitationQuestionTimeoutMs')
      const reconnectInitialDelayMs = readPositive(draft.reconnectInitialDelayMs, 'reconnectInitialDelayMs')
      const reconnectMaxDelayMs = readPositive(draft.reconnectMaxDelayMs, 'reconnectMaxDelayMs')
      const reconnectMaxAttempts = readPositive(draft.reconnectMaxAttempts, 'reconnectMaxAttempts')
      if (reconnectInitialDelayMs !== undefined && reconnectMaxDelayMs !== undefined
        && reconnectInitialDelayMs > reconnectMaxDelayMs) {
        errors.reconnectInitialDelayMs = translate(t, 'errReconnectOrder')
      }

      let oauth
      if (isHttp && draft.oauthEnabled) {
        if (Object.keys(headers).some(key => key.toLowerCase() === 'authorization')) {
          errors.oauth = translate(t, 'errOAuthHeader')
        }
        const requestTimeoutMs = readPositive(draft.oauthRequestTimeoutMs, 'oauthRequestTimeoutMs')
        const authorizationTimeoutMs = readPositive(draft.oauthAuthorizationTimeoutMs, 'oauthAuthorizationTimeoutMs')
        const registration = draft.oauthClientRegistration === 'cimd' || draft.oauthClientRegistration === 'dcr'
          ? draft.oauthClientRegistration : 'auto'
        const clientMetadataUrl = draft.oauthClientMetadataUrl.trim()
        if (clientMetadataUrl !== '') {
          let valid = false
          try {
            const url = new URL(clientMetadataUrl)
            valid = url.protocol === 'https:' && url.pathname !== '' && url.pathname !== '/'
          } catch {}
          if (!valid) errors.oauthClientMetadataUrl = translate(t, 'errOAuthClientMetadataUrl')
        }
        if (registration === 'cimd' && clientMetadataUrl === '') {
          errors.oauthClientMetadataUrl = translate(t, 'errOAuthClientMetadataUrl')
        }
        oauth = {
          ...(draft.oauthScope.trim() === '' ? {} : { scope: draft.oauthScope.trim() }),
          ...(draft.oauthClientId.trim() === '' ? {} : { clientId: draft.oauthClientId.trim() }),
          ...(registration === 'auto' ? {} : { clientRegistration: registration }),
          ...(clientMetadataUrl === '' ? {} : { clientMetadataUrl }),
          requestTimeoutMs,
          authorizationTimeoutMs,
        }
      }

      let config
      const disabledTools = Array.isArray(draft.disabledTools)
        ? draft.disabledTools.filter(rawName => typeof rawName === 'string')
        : []
      if (isHttp) {
        config = {
          transport: 'streamable-http',
          enabled: draft.enabled !== false,
          ...(disabledTools.length === 0 ? {} : { disabledTools }),
          url: draft.url.trim(),
          headers,
          ...(oauth === undefined ? {} : { oauth }),
          reconnect: {
            enabled: draft.reconnectEnabled,
            initialDelayMs: reconnectInitialDelayMs,
            maxDelayMs: reconnectMaxDelayMs,
            maxAttempts: reconnectMaxAttempts,
          },
          toolCallTimeoutMs,
          elicitationTimeoutMs,
          elicitationQuestionTimeoutMs,
        }
      } else {
        config = {
          transport: 'stdio',
          enabled: draft.enabled !== false,
          ...(disabledTools.length === 0 ? {} : { disabledTools }),
          command: draft.command.trim(),
          args,
          env,
          ...(draft.cwd.trim() === '' ? {} : { cwd: draft.cwd.trim() }),
          reconnect: {
            enabled: draft.reconnectEnabled,
            initialDelayMs: reconnectInitialDelayMs,
            maxDelayMs: reconnectMaxDelayMs,
            maxAttempts: reconnectMaxAttempts,
          },
          toolCallTimeoutMs,
          elicitationTimeoutMs,
          elicitationQuestionTimeoutMs,
        }
      }
      return { errors, config }
    }

    function serverTarget(server) {
      if (!isRecord(server)) return ''
      if (server.transport === 'stdio') {
        return [asText(server.command), ...(Array.isArray(server.args) ? server.args.map(String) : [])]
          .filter(part => part !== '').join(' ')
      }
      return asText(server.url)
    }

    const CSS = `
.mcp-ui-root { display:flex; flex-direction:column; gap:16px; color:var(--dsw-alias-label-primary); font-size:13px; line-height:20px; }
.mcp-ui-root *, .mcp-ui-root *::before, .mcp-ui-root *::after { box-sizing:border-box; }
.mcp-ui-head { display:flex; justify-content:space-between; align-items:flex-start; gap:16px; flex-wrap:wrap; }
.mcp-ui-title { margin:0; font-size:14px; font-weight:600; line-height:22px; }
.mcp-ui-desc { margin:4px 0 0; color:var(--dsw-alias-label-secondary); font-size:12.5px; line-height:18px; }
.mcp-ui-meta { color:var(--dsw-alias-label-tertiary); font-size:12px; margin-top:5px; }
.mcp-ui-banner { border:.5px solid var(--dsw-alias-border-l2); border-radius:8px; padding:10px 12px; background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary); display:flex; flex-direction:column; gap:2px; }
.mcp-ui-banner[data-kind=error] { border-color:var(--dsw-alias-state-error-primary); color:var(--dsw-alias-state-error-primary); }
.mcp-ui-banner[data-kind=success] { border-color:var(--dsw-alias-state-success-primary); color:var(--dsw-alias-state-success-primary); }
.mcp-ui-btn { border:.5px solid var(--dsw-alias-border-l3); border-radius:7px; background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); padding:5px 10px; font:inherit; font-size:12.5px; line-height:18px; cursor:pointer; white-space:nowrap; }
.mcp-ui-btn:hover:not(:disabled) { background:var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-3)); }
.mcp-ui-btn:focus-visible { outline:var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); outline-offset:2px; }
.mcp-ui-btn:disabled { opacity:.55; cursor:default; }
.mcp-ui-btn-primary { background:var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary)); border-color:var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary)); color:var(--dsw-alias-label-primary-foreground, #fff); }
.mcp-ui-btn-primary:hover:not(:disabled) { background:var(--dsw-alias-button-primary-hover, var(--dsw-alias-brand-primary)); border-color:var(--dsw-alias-button-primary-hover, var(--dsw-alias-brand-primary)); filter:none; }
.mcp-ui-btn-danger { color:var(--dsw-alias-state-error-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, var(--dsw-alias-border-l3)); }
.mcp-ui-list { display:flex; flex-direction:column; gap:8px; margin:0; padding:0; list-style:none; }
.mcp-ui-card { border:.5px solid var(--dsw-alias-border-l2); border-radius:10px; background:var(--dsw-alias-bg-layer-1); padding:12px 14px; display:flex; flex-direction:column; gap:6px; }
.mcp-ui-card-head { display:flex; align-items:center; gap:8px; flex-wrap:wrap; min-width:0; }
.mcp-ui-name { color:var(--dsw-alias-label-primary); font-family:var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size:12.5px; overflow-wrap:anywhere; }
.mcp-ui-badge { color:var(--dsw-alias-label-secondary); border:.5px solid var(--dsw-alias-border-l3); border-radius:5px; background:var(--dsw-alias-bg-layer-2); padding:1px 6px; font-size:11px; line-height:16px; white-space:nowrap; }
.mcp-ui-badge-accent { color:var(--dsw-alias-brand-primary); border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, var(--dsw-alias-border-l3)); }
.mcp-ui-actions { display:flex; gap:6px; margin-left:auto; }
.mcp-ui-target { margin:0; color:var(--dsw-alias-label-secondary); font-size:12.5px; line-height:18px; overflow-wrap:anywhere; }
.mcp-ui-status-row { display:flex; align-items:center; gap:8px; flex-wrap:wrap; color:var(--dsw-alias-label-secondary); font-size:12px; line-height:17px; }
.mcp-ui-status-dot { width:7px; height:7px; border-radius:50%; background:var(--dsw-alias-label-tertiary); flex:none; }
.mcp-ui-status-row[data-state=connected] .mcp-ui-status-dot { background:var(--dsw-alias-state-success-primary); }
.mcp-ui-status-row[data-state=connected] .mcp-ui-status-label { color:var(--dsw-alias-state-success-primary); }
.mcp-ui-status-row[data-state=reconnecting] .mcp-ui-status-dot,
.mcp-ui-status-row[data-state=authorizing] .mcp-ui-status-dot { background:var(--dsw-alias-brand-primary); }
.mcp-ui-status-row[data-state=failed] .mcp-ui-status-dot,
.mcp-ui-status-row[data-state=conflict] .mcp-ui-status-dot { background:var(--dsw-alias-state-error-primary); }
.mcp-ui-status-row[data-state=failed] .mcp-ui-status-label,
.mcp-ui-status-row[data-state=conflict] .mcp-ui-status-label { color:var(--dsw-alias-state-error-primary); }
.mcp-ui-status-label { font-weight:500; }
.mcp-ui-status-detail { margin:0; color:var(--dsw-alias-label-tertiary); font-size:11.5px; line-height:17px; overflow-wrap:anywhere; }
.mcp-ui-status-detail[data-kind=error] { color:var(--dsw-alias-state-error-primary); }
.mcp-ui-link { color:var(--dsw-alias-brand-primary); text-decoration:underline; overflow-wrap:anywhere; }
.mcp-ui-tool-actions { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
.mcp-ui-tool-list { display:flex; flex-direction:column; gap:6px; margin:0; padding:8px 10px; list-style:none; border:.5px solid var(--dsw-alias-border-l2); border-radius:8px; background:var(--dsw-alias-bg-layer-2); }
.mcp-ui-tool-list-head { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
.mcp-ui-tool-item { display:flex; flex-direction:column; gap:2px; min-width:0; }
.mcp-ui-tool-item + .mcp-ui-tool-item { border-top:.5px solid var(--dsw-alias-border-l2); padding-top:6px; }
.mcp-ui-tool-head { display:flex; align-items:flex-start; gap:6px; flex-wrap:wrap; min-width:0; }
.mcp-ui-tool-controls { display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-left:auto; }
.mcp-ui-btn-small { padding:2px 7px; font-size:11.5px; line-height:16px; }
.mcp-ui-tool-check { font-size:11.5px; line-height:16px; }
.mcp-ui-tool-name { font-family:var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size:12px; color:var(--dsw-alias-label-primary); overflow-wrap:anywhere; }
.mcp-ui-tool-item[data-enabled=false] .mcp-ui-tool-name { color:var(--dsw-alias-label-tertiary); }
.mcp-ui-tool-item[data-enabled=false] .mcp-ui-tool-desc { opacity:.7; }
.mcp-ui-tool-desc { margin:0; color:var(--dsw-alias-label-secondary); font-size:11.5px; line-height:17px; overflow-wrap:anywhere; white-space:pre-wrap; }
.mcp-ui-tool-detail { border-top:.5px solid var(--dsw-alias-border-l2); padding-top:6px; display:flex; flex-direction:column; gap:5px; }
.mcp-ui-tool-meta { display:flex; gap:14px; flex-wrap:wrap; margin:0; font-size:11.5px; line-height:17px; color:var(--dsw-alias-label-secondary); }
.mcp-ui-tool-meta > div { display:flex; gap:4px; }
.mcp-ui-tool-meta dt { margin:0; font-weight:500; }
.mcp-ui-tool-meta dd { margin:0; }
.mcp-ui-tool-schema { margin:0; padding:8px; border:.5px solid var(--dsw-alias-border-l2); border-radius:6px; background:var(--dsw-alias-bg-layer-1); font-family:var(--ds-font-family-code, var(--dsw-font-mono, ui-monospace, Menlo, monospace)); font-size:11px; line-height:16px; overflow:auto; max-height:320px; white-space:pre; }
.mcp-ui-server-toggle { white-space:nowrap; }
.mcp-ui-tool-empty { margin:0; color:var(--dsw-alias-label-tertiary); font-size:12px; }
.mcp-ui-resource-section { display:flex; flex-direction:column; gap:4px; }
.mcp-ui-resource-list { display:flex; flex-direction:column; gap:6px; }
.mcp-ui-resource-item { display:flex; flex-direction:column; gap:2px; min-width:0; }
.mcp-ui-resource-item + .mcp-ui-resource-item { border-top:.5px solid var(--dsw-alias-border-l2); padding-top:6px; }
.mcp-ui-resource-head { display:flex; align-items:flex-start; gap:6px; flex-wrap:wrap; min-width:0; }
.mcp-ui-resource-name { margin:0; color:var(--dsw-alias-label-secondary); font-size:11.5px; line-height:17px; }
.mcp-ui-confirm { border-top:.5px solid var(--dsw-alias-border-l2); margin-top:4px; padding-top:8px; display:flex; flex-wrap:wrap; align-items:center; gap:8px; font-size:12.5px; }
.mcp-ui-confirm > span:first-child { flex:1 1 220px; }
.mcp-ui-empty { border:.5px dashed var(--dsw-alias-border-l3); border-radius:10px; padding:28px 16px; color:var(--dsw-alias-label-secondary); display:flex; flex-direction:column; align-items:center; gap:6px; text-align:center; }
.mcp-ui-empty strong { color:var(--dsw-alias-label-primary); font-size:13.5px; font-weight:500; }
.mcp-ui-editor { border:.5px solid var(--dsw-alias-border-l3); border-radius:10px; background:var(--dsw-alias-bg-layer-1); padding:16px; display:flex; flex-direction:column; gap:12px; }
.mcp-ui-editor-head { display:flex; align-items:center; justify-content:space-between; gap:12px; }
.mcp-ui-editor-title { margin:0; font-size:14px; font-weight:600; line-height:22px; }
.mcp-ui-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:12px 16px; }
.mcp-ui-field { display:flex; flex-direction:column; gap:4px; min-width:0; }
.mcp-ui-field-wide { grid-column:1 / -1; }
.mcp-ui-label { font-size:12.5px; font-weight:500; }
.mcp-ui-input { width:100%; border:.5px solid var(--dsw-alias-border-l3); border-radius:6px; background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); font:inherit; font-size:12.5px; line-height:18px; padding:6px 8px; }
.mcp-ui-input:focus-visible { outline:var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); outline-offset:1px; }
.mcp-ui-input[aria-invalid=true] { border-color:var(--dsw-alias-state-error-primary); }
textarea.mcp-ui-input { min-height:70px; resize:vertical; font-family:var(--ds-font-family-code, var(--dsw-font-mono, ui-monospace, Menlo, monospace)); line-height:18px; }
.mcp-ui-transfer-text { min-height:220px; }
select.mcp-ui-input { width:auto; min-width:150px; }
.mcp-ui-hint { margin:0; color:var(--dsw-alias-label-tertiary); font-size:11.5px; line-height:17px; }
.mcp-ui-error { margin:0; color:var(--dsw-alias-state-error-primary); font-size:11.5px; line-height:17px; }
.mcp-ui-check { display:inline-flex; align-items:center; gap:6px; font-size:12.5px; }
.mcp-ui-check input { accent-color:var(--dsw-alias-brand-primary); width:15px; height:15px; }
.mcp-ui-section { border-top:.5px solid var(--dsw-alias-border-l2); padding-top:10px; display:flex; flex-direction:column; gap:8px; }
.mcp-ui-section-title { margin:0; font-size:12.5px; font-weight:500; color:var(--dsw-alias-label-secondary); }
.mcp-ui-advanced { border-top:.5px solid var(--dsw-alias-border-l2); padding-top:10px; }
.mcp-ui-advanced > summary { cursor:pointer; color:var(--dsw-alias-label-secondary); font-size:12.5px; font-weight:500; }
.mcp-ui-advanced[open] > summary { margin-bottom:10px; }
.mcp-ui-actions-row { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
.mcp-ui-status { color:var(--dsw-alias-label-secondary); }
.mcp-ui-page { height:100%; width:100%; flex:1; min-height:0; overflow-y:auto; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); }
.mcp-ui-page-inner { width:100%; max-width:calc(960px + 2 * clamp(24px, 4vw, 48px)); margin:0 auto; padding:calc(28px + var(--dsh-frame-top-clearance, 0px)) clamp(24px, 4vw, 48px) 48px; box-sizing:border-box; display:flex; flex-direction:column; gap:20px; }
.mcp-ui-page-head { display:flex; flex-direction:column; }
.mcp-ui-page-title { margin:0; font-size:20px; font-weight:500; line-height:28px; }
.mcp-ui-page-desc { margin:4px 0 0; color:var(--dsw-alias-label-secondary); font-size:13px; line-height:20px; }
@media (prefers-reduced-motion: reduce) { .mcp-ui-root * { transition:none !important; } }
`

    function Field({ id, label, hint, error, wide, children }) {
      return h('div', { className: 'mcp-ui-field' + (wide ? ' mcp-ui-field-wide' : '') }, [
        h('label', { key: 'label', className: 'mcp-ui-label', htmlFor: id }, label),
        React.cloneElement(children, { key: 'control' }),
        hint === undefined ? null : h('p', { key: 'hint', className: 'mcp-ui-hint' }, hint),
        error === undefined ? null : h('p', { key: 'error', className: 'mcp-ui-error', role: 'alert' }, error),
      ])
    }

    function TextInput({ id, label, hint, error, value, onChange, textarea, type, placeholder, disabled }) {
      const input = textarea === true
        ? h('textarea', {
            id,
            className: 'mcp-ui-input',
            value,
            placeholder,
            disabled,
            'aria-invalid': error === undefined ? undefined : 'true',
            onChange: event => onChange(event.target.value),
          })
        : h('input', {
            id,
            className: 'mcp-ui-input',
            type: type || 'text',
            value,
            placeholder,
            disabled,
            'aria-invalid': error === undefined ? undefined : 'true',
            onChange: event => onChange(event.target.value),
          })
      return h(Field, { id, label, hint, error, wide: textarea === true }, input)
    }

    function createRemoteConfigForm() {
      let snapshot = {
        status: 'loading', writable: true, revision: undefined,
        user: undefined, value: undefined, base: undefined, error: undefined, runtime: {},
      }
      const listeners = new Set()
      let disposed = false
      const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
      const notify = () => { for (const listener of [...listeners]) listener() }
      const setSnapshot = next => { snapshot = next; notify() }

      async function fetchOnce() {
        const response = await fetch(SERVER_ADMIN_PATH, {
          method: 'GET',
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
        })
        let data
        try { data = await response.json() } catch { data = undefined }
        if (!response.ok) {
          throw new Error(isRecord(data) && typeof data.error === 'string' ? data.error : `HTTP ${response.status}`)
        }
        if (!isRecord(data) || typeof data.revision !== 'string' || !isRecord(data.servers)) {
          throw new Error('The server list response is invalid.')
        }
        snapshot = {
          status: 'ready', writable: true, revision: data.revision,
          user: { servers: data.servers }, value: { servers: data.servers }, base: undefined, error: undefined,
          runtime: isRecord(data.runtime) ? data.runtime : {},
        }
        notify()
      }

      async function load(attempts = 5) {
        if (disposed) return
        if (snapshot.status !== 'ready') setSnapshot({ ...snapshot, status: 'loading' })
        let lastError
        for (let index = 0; index < attempts; index += 1) {
          try {
            await fetchOnce()
            return
          } catch (error) {
            lastError = error
            if (index + 1 < attempts) await sleep(100 * (index + 1))
          }
        }
        if (snapshot.status !== 'ready') {
          setSnapshot({
            ...snapshot, status: 'unavailable', writable: false,
            error: String(lastError && lastError.message ? lastError.message : lastError),
          })
        }
      }

      async function waitForNewRevision(previousRevision) {
        for (let index = 0; index < 20; index += 1) {
          await load(1)
          if (snapshot.status === 'ready' && snapshot.revision !== previousRevision) return true
          await sleep(100)
        }
        return false
      }

      async function mutate(ops, expectedRevision) {
        const operation = ops && ops.length === 1 ? ops[0] : undefined
        if (operation === undefined || operation.op !== 'set' || !Array.isArray(operation.path)
          || operation.path.length !== 1 || operation.path[0] !== 'servers') {
          throw new Error('Unsupported server configuration change.')
        }
        let response
        try {
          response = await fetch(SERVER_ADMIN_PATH, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'X-Dsh-Mcp-Client-Admin': '1' },
            body: JSON.stringify({ revision: expectedRevision, servers: operation.value }),
          })
        } catch (error) {
          // The old route can disappear while the plugin reloads after a
          // successful write. Reload once to see whether the change landed.
          await load(2)
          if (snapshot.status === 'ready' && isRecord(snapshot.user) && isRecord(snapshot.user.servers)
            && JSON.stringify(snapshot.user.servers) === JSON.stringify(operation.value)) return true
          throw error
        }
        let data
        try { data = await response.json() } catch { data = undefined }
        if (response.status === 409) {
          await load(2)
          return false
        }
        if (!response.ok) {
          throw new Error(isRecord(data) && typeof data.error === 'string' ? data.error : `HTTP ${response.status}`)
        }
        await waitForNewRevision(expectedRevision)
        return true
      }

      async function act(action, serverName) {
        let response
        try {
          response = await fetch(SERVER_ADMIN_PATH, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'X-Dsh-Mcp-Client-Admin': '1' },
            body: JSON.stringify({ revision: snapshot.revision, action, serverName }),
          })
        } catch (error) {
          await load(2)
          throw error
        }
        let data
        try { data = await response.json() } catch { data = undefined }
        if (response.status === 409) {
          await load(2)
          return { stale: true }
        }
        if (!response.ok) {
          throw new Error(isRecord(data) && typeof data.error === 'string' ? data.error : `HTTP ${response.status}`)
        }
        await load(2)
        return isRecord(data) ? data : { ok: true }
      }

      async function exportConfig(format) {
        const response = await fetch(SERVER_ADMIN_PATH, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'X-Dsh-Mcp-Client-Admin': '1' },
          body: JSON.stringify({ revision: snapshot.revision, exportConfig: { format } }),
        })
        let data
        try { data = await response.json() } catch { data = undefined }
        if (response.status === 409) {
          await load(2)
          return { stale: true }
        }
        if (!response.ok) {
          throw new Error(isRecord(data) && typeof data.error === 'string' ? data.error : `HTTP ${response.status}`)
        }
        return isRecord(data) ? data : {}
      }

      async function importConfig(text, format, mode) {
        const expectedRevision = snapshot.revision
        let response
        try {
          response = await fetch(SERVER_ADMIN_PATH, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'X-Dsh-Mcp-Client-Admin': '1' },
            body: JSON.stringify({ revision: expectedRevision, importConfig: { text, format, mode } }),
          })
        } catch (error) {
          await load(2)
          throw error
        }
        let data
        try { data = await response.json() } catch { data = undefined }
        if (response.status === 409) {
          await load(2)
          return { stale: true }
        }
        if (!response.ok) {
          throw new Error(isRecord(data) && typeof data.error === 'string' ? data.error : `HTTP ${response.status}`)
        }
        await waitForNewRevision(expectedRevision)
        return isRecord(data) ? data : { ok: true }
      }

      void load()
      return {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        mutate,
        act,
        exportConfig,
        importConfig,
        refresh: () => load(1),
        dispose() { disposed = true; listeners.clear() },
      }
    }

    function ServerManager(props) {
      const t = useCallback((key, params) => translate(props.t, key, params), [props.t])
      const configForm = props.configForm
      const [snapshot, setSnapshot] = useState(() => configForm.getSnapshot())
      const [editor, setEditor] = useState(null)
      const [saving, setSaving] = useState(false)
      const [notice, setNotice] = useState(null)
      const [pendingRemove, setPendingRemove] = useState(null)
      const [pendingLogout, setPendingLogout] = useState(null)
      const [openTools, setOpenTools] = useState({})
      const [openToolDetails, setOpenToolDetails] = useState({})
      const [copiedTool, setCopiedTool] = useState(null)
      const [transfer, setTransfer] = useState(null)
      const [resourceViews, setResourceViews] = useState({})
      const [promptViews, setPromptViews] = useState({})
      const [pendingActions, setPendingActions] = useState({})

      useEffect(() => {
        const sync = () => setSnapshot(configForm.getSnapshot())
        sync()
        return configForm.subscribe(sync)
      }, [configForm])

      const servers = readServers(snapshot)
      const entries = Object.entries(servers).sort(([left], [right]) => left.localeCompare(right))
      const writable = snapshot.writable === true && snapshot.status === 'ready'
      const runtime = isRecord(snapshot.runtime) ? snapshot.runtime : {}

      // Connection state changes outside the page (a dropped connection,
      // background reconnect attempts, an OAuth callback, list changes).
      // Poll the same-origin read API while the page is visible so those
      // states and the registered tool list stay current without a reload.
      useEffect(() => {
        if ((props.view !== 'page' && props.standalone !== true) || snapshot.status !== 'ready') return
        const timer = setInterval(() => { void configForm.refresh() }, 3000)
        return () => clearInterval(timer)
      }, [configForm, props.standalone, props.view, snapshot.status])

      const startAdd = useCallback(() => {
        setPendingRemove(null)
        setPendingLogout(null)
        setNotice(null)
        setEditor({ mode: 'add', originalName: null, draft: newDraft(), errors: {} })
      }, [])

      const startEdit = useCallback(name => {
        setPendingRemove(null)
        setPendingLogout(null)
        setNotice(null)
        setEditor({ mode: 'edit', originalName: name, draft: toDraft(name, servers[name]), errors: {} })
      }, [servers])

      const cancelEditor = useCallback(() => {
        if (saving) return
        setEditor(null)
        setNotice(null)
      }, [saving])

      const updateDraft = useCallback(patch => {
        setEditor(previous => previous === null ? previous : ({ ...previous, draft: { ...previous.draft, ...patch }, errors: {} }))
      }, [])

      const saveEditor = useCallback(async () => {
        if (editor === null || saving || !writable) return
        const result = validateAndBuild(editor.draft, editor.originalName, servers, t)
        if (Object.keys(result.errors).length > 0) {
          setEditor(previous => previous === null ? previous : ({ ...previous, errors: result.errors }))
          return
        }
        const nextServers = { ...servers }
        if (editor.originalName !== null && editor.originalName !== editor.draft.name.trim()) {
          delete nextServers[editor.originalName]
        }
        nextServers[editor.draft.name.trim()] = result.config
        setSaving(true)
        setNotice(null)
        try {
          const accepted = await configForm.mutate(
            [{ op: 'set', path: ['servers'], value: nextServers }],
            snapshot.revision,
          )
          if (!accepted) {
            setNotice({ kind: 'error', text: t('saveRejected') })
            return
          }
          setEditor(null)
          setNotice({ kind: 'success', text: t('saved') })
        } catch (error) {
          setNotice({ kind: 'error', text: t('saveFailed', { error: String(error && error.message ? error.message : error) }) })
        } finally {
          setSaving(false)
        }
      }, [configForm, editor, saving, servers, snapshot.revision, t, writable])

      const removeServer = useCallback(async name => {
        if (saving || !writable) return
        const nextServers = { ...servers }
        delete nextServers[name]
        setSaving(true)
        setNotice(null)
        try {
          const accepted = await configForm.mutate(
            [{ op: 'set', path: ['servers'], value: nextServers }],
            snapshot.revision,
          )
          if (!accepted) {
            setNotice({ kind: 'error', text: t('saveRejected') })
            return
          }
          setPendingRemove(null)
          if (editor !== null && editor.originalName === name) setEditor(null)
          setNotice({ kind: 'success', text: t('saved') })
        } catch (error) {
          setNotice({ kind: 'error', text: t('saveFailed', { error: String(error && error.message ? error.message : error) }) })
        } finally {
          setSaving(false)
        }
      }, [configForm, editor, saving, servers, snapshot.revision, t, writable])

      const toggleTools = useCallback(name => {
        setOpenTools(previous => ({ ...previous, [name]: !previous[name] }))
      }, [])

      const toggleToolDetails = useCallback(key => {
        setOpenToolDetails(previous => ({ ...previous, [key]: !previous[key] }))
      }, [])

      const toggleServerEnabled = useCallback(async name => {
        if (saving || !writable) return
        const current = servers[name]
        if (!isRecord(current)) return
        const nextEnabled = current.enabled === false
        const nextServers = { ...servers, [name]: { ...current, enabled: nextEnabled } }
        setSaving(true)
        setNotice(null)
        try {
          const accepted = await configForm.mutate(
            [{ op: 'set', path: ['servers'], value: nextServers }],
            snapshot.revision,
          )
          if (!accepted) {
            setNotice({ kind: 'error', text: t('saveRejected') })
            return
          }
          setNotice({ kind: 'success', text: t(nextEnabled ? 'serverEnabledNotice' : 'serverDisabledNotice', { name }) })
        } catch (error) {
          setNotice({ kind: 'error', text: t('saveFailed', { error: String(error && error.message ? error.message : error) }) })
        } finally {
          setSaving(false)
        }
      }, [configForm, saving, servers, snapshot.revision, t, writable])

      const toggleToolEnabled = useCallback(async (serverName, rawName, enabled) => {
        if (saving || !writable) return
        const current = servers[serverName]
        if (!isRecord(current)) return
        const disabledTools = Array.isArray(current.disabledTools)
          ? current.disabledTools.filter(value => typeof value === 'string')
          : []
        const nextDisabled = new Set(disabledTools)
        if (enabled) nextDisabled.add(rawName)
        else nextDisabled.delete(rawName)
        const nextServers = {
          ...servers,
          [serverName]: { ...current, disabledTools: [...nextDisabled] },
        }
        setSaving(true)
        setNotice(null)
        try {
          const accepted = await configForm.mutate(
            [{ op: 'set', path: ['servers'], value: nextServers }],
            snapshot.revision,
          )
          if (!accepted) {
            setNotice({ kind: 'error', text: t('saveRejected') })
            return
          }
          setNotice({ kind: 'success', text: t('saved') })
        } catch (error) {
          setNotice({ kind: 'error', text: t('saveFailed', { error: String(error && error.message ? error.message : error) }) })
        } finally {
          setSaving(false)
        }
      }, [configForm, saving, servers, snapshot.revision, t, writable])

      const copyToolName = useCallback(async name => {
        const copied = await copyTextToClipboard(name)
        if (copied) {
          setCopiedTool(name)
          setNotice(null)
        } else {
          setNotice({ kind: 'error', text: t('copyFailed') })
        }
      }, [t])

      const openExport = useCallback(async format => {
        if (snapshot.status !== 'ready') return
        setNotice(null)
        setTransfer({ mode: 'export', format, loading: true, text: '', filename: '', error: null, copied: false })
        try {
          const result = await configForm.exportConfig(format)
          if (result && result.stale) {
            setTransfer(null)
            setNotice({ kind: 'error', text: t('actionStale') })
            return
          }
          if (!result || typeof result.text !== 'string') throw new Error('Invalid export response.')
          setTransfer({
            mode: 'export',
            format,
            loading: false,
            text: result.text,
            filename: typeof result.filename === 'string' ? result.filename : '',
            error: null,
            copied: false,
          })
        } catch (error) {
          setTransfer({
            mode: 'export', format, loading: false, text: '', filename: '',
            error: t('exportFailed', { error: String(error && error.message ? error.message : error) }),
            copied: false,
          })
        }
      }, [configForm, snapshot.status, t])

      const openImport = useCallback(() => {
        if (snapshot.status !== 'ready') return
        setNotice(null)
        setTransfer({ mode: 'import', text: '', format: 'auto', importMode: 'merge', busy: false, error: null, warnings: [] })
      }, [snapshot.status])

      const closeTransfer = useCallback(() => setTransfer(null), [])

      const updateTransfer = useCallback(patch => {
        setTransfer(previous => previous === null ? previous : { ...previous, ...patch, error: null })
      }, [])

      const chooseImportFile = useCallback(async event => {
        const target = event && event.target
        const file = target && target.files && target.files[0]
        if (file === undefined) return
        try {
          const text = await file.text()
          const fileName = String(file.name || '').toLowerCase()
          const format = fileName.endsWith('.yaml') || fileName.endsWith('.yml') ? 'yaml'
            : fileName.endsWith('.json') ? 'json' : 'auto'
          setTransfer(previous => previous === null || previous.mode !== 'import'
            ? previous
            : { ...previous, text: String(text), format, error: null })
        } catch (error) {
          setTransfer(previous => previous === null ? previous : {
            ...previous,
            error: t('fileReadFailed', { error: String(error && error.message ? error.message : error) }),
          })
        }
      }, [t])

      const copyTransfer = useCallback(async () => {
        if (transfer === null) return
        const copied = await copyTextToClipboard(transfer.text)
        setTransfer(previous => previous === null ? previous : copied
          ? { ...previous, copied: true, error: null }
          : { ...previous, error: t('copyConfigFailed') })
      }, [transfer, t])

      const downloadTransfer = useCallback(() => {
        if (transfer === null) return
        const type = transfer.format === 'yaml' ? 'application/yaml;charset=utf-8' : 'application/json;charset=utf-8'
        const filename = transfer.filename || (transfer.format === 'yaml' ? 'mcp.yaml' : 'mcp.json')
        if (!downloadTextFile(filename, transfer.text, type)) {
          setTransfer(previous => previous === null ? previous : {
            ...previous,
            error: t('exportFailed', { error: 'download is not available' }),
          })
        }
      }, [transfer, t])

      const submitImport = useCallback(async () => {
        if (transfer === null || transfer.mode !== 'import' || transfer.busy) return
        if (transfer.text.trim() === '') {
          setTransfer(previous => previous === null ? previous : { ...previous, error: t('importEmpty') })
          return
        }
        setTransfer(previous => previous === null ? previous : { ...previous, busy: true, error: null, warnings: [] })
        try {
          const result = await configForm.importConfig(transfer.text, transfer.format, transfer.importMode)
          if (result && result.stale) {
            setTransfer(previous => previous === null ? previous : { ...previous, busy: false, error: t('actionStale') })
            return
          }
          const warnings = result && Array.isArray(result.warnings)
            ? result.warnings.filter(item => typeof item === 'string')
            : []
          const count = result && typeof result.imported === 'number' ? result.imported : 0
          setTransfer(null)
          setEditor(null)
          setPendingRemove(null)
          setPendingLogout(null)
          setNotice({
            kind: 'success',
            text: warnings.length === 0
              ? t('importSuccess', { count })
              : t('importSuccess', { count }) + ' ' + t('importWarnings', { count: warnings.length }) + ' ' + warnings.join('; '),
          })
        } catch (error) {
          setTransfer(previous => previous === null ? previous : {
            ...previous,
            busy: false,
            error: t('importFailed', { error: String(error && error.message ? error.message : error) }),
          })
        }
      }, [configForm, transfer, t])

      const loadResources = useCallback(async name => {
        setResourceViews(previous => ({
          ...previous,
          [name]: { ...(previous[name] || {}), loading: true, error: null },
        }))
        try {
          const result = await configForm.act('listResources', name)
          if (result && result.stale) {
            setResourceViews(previous => ({
              ...previous,
              [name]: { ...(previous[name] || {}), loading: false, error: t('actionStale') },
            }))
            return
          }
          const resources = result && Array.isArray(result.resources)
            ? result.resources.filter(item => isRecord(item) && typeof item.uri === 'string')
            : []
          const resourceTemplates = result && Array.isArray(result.resourceTemplates)
            ? result.resourceTemplates.filter(item => isRecord(item) && typeof item.uriTemplate === 'string')
            : []
          setResourceViews(previous => ({
            ...previous,
            [name]: {
              ...(previous[name] || {}),
              loading: false,
              loaded: true,
              error: null,
              resources,
              resourceTemplates,
            },
          }))
        } catch (error) {
          setResourceViews(previous => ({
            ...previous,
            [name]: {
              ...(previous[name] || {}),
              loading: false,
              error: t('resourcesError', { error: String(error && error.message ? error.message : error) }),
            },
          }))
        }
      }, [configForm, t])

      const toggleResources = useCallback(name => {
        const current = resourceViews[name]
        const nextOpen = !(current && current.open)
        setResourceViews(previous => ({
          ...previous,
          [name]: { ...(previous[name] || {}), open: nextOpen },
        }))
        if (nextOpen && (!current || current.loaded !== true)) void loadResources(name)
      }, [loadResources, resourceViews])

      const loadPrompts = useCallback(async name => {
        setPromptViews(previous => ({
          ...previous,
          [name]: { ...(previous[name] || {}), loading: true, error: null },
        }))
        try {
          const result = await configForm.act('listPrompts', name)
          if (result && result.stale) {
            setPromptViews(previous => ({
              ...previous,
              [name]: { ...(previous[name] || {}), loading: false, error: t('actionStale') },
            }))
            return
          }
          const prompts = result && Array.isArray(result.prompts)
            ? result.prompts.filter(item => isRecord(item) && typeof item.name === 'string')
            : []
          setPromptViews(previous => ({
            ...previous,
            [name]: { ...(previous[name] || {}), loading: false, loaded: true, error: null, prompts },
          }))
        } catch (error) {
          setPromptViews(previous => ({
            ...previous,
            [name]: {
              ...(previous[name] || {}),
              loading: false,
              error: t('promptsError', { error: String(error && error.message ? error.message : error) }),
            },
          }))
        }
      }, [configForm, t])

      const togglePrompts = useCallback(name => {
        const current = promptViews[name]
        const nextOpen = !(current && current.open)
        setPromptViews(previous => ({
          ...previous,
          [name]: { ...(previous[name] || {}), open: nextOpen },
        }))
        if (nextOpen && (!current || current.loaded !== true)) void loadPrompts(name)
      }, [loadPrompts, promptViews])

      const runAction = useCallback(async (kind, name) => {
        if (saving || pendingActions[name]) return
        setPendingActions(previous => ({ ...previous, [name]: kind }))
        setNotice(null)
        try {
          const result = await configForm.act(kind, name)
          if (result && result.stale) {
            setNotice({ kind: 'error', text: t('actionStale') })
            return
          }
          if (kind === 'logout') {
            setPendingLogout(null)
            setNotice({ kind: 'success', text: t('logoutComplete', { name }) })
          } else if (kind === 'reconnect') {
            setNotice({ kind: 'success', text: t('reconnected', { name }) })
          } else if (result && result.outcome === 'authorized') {
            setNotice({ kind: 'success', text: t('authorizeComplete', { name }) })
          } else {
            setNotice({ kind: 'success', text: t('authorizePending', { name }) })
          }
        } catch (error) {
          setNotice({ kind: 'error', text: t('actionFailed', { error: String(error && error.message ? error.message : error) }) })
        } finally {
          setPendingActions(previous => {
            const next = { ...previous }
            delete next[name]
            return next
          })
        }
      }, [configForm, pendingActions, saving, snapshot.revision, t])

      function statusLabel(status) {
        switch (status.state) {
          case 'connected': return t('statusConnected')
          case 'connecting': return t('statusConnecting')
          case 'reconnecting': return t('statusReconnecting', { attempt: status.attempt, maxAttempts: status.maxAttempts })
          case 'authorizing': return t('statusAuthorizing')
          case 'failed': return t('statusFailed')
          case 'conflict': return t('statusConflict')
          case 'disabled': return t('statusDisabled')
          default: return String(status.state)
        }
      }

      function statusDetails(status, authorizationUrl) {
        if (status.state === 'reconnecting') {
          return [
            status.lastError === undefined ? null : h('p', { key: 'error', className: 'mcp-ui-status-detail', 'data-kind': 'error' }, status.lastError),
            status.nextRetryAt === undefined ? null : h('p', { key: 'retry', className: 'mcp-ui-status-detail' },
              t('nextRetry', { time: new Date(status.nextRetryAt).toLocaleTimeString() })),
          ]
        }
        if (status.state === 'authorizing') {
          return [
            authorizationUrl === undefined ? null : h('p', { key: 'link', className: 'mcp-ui-status-detail' }, [
              h('a', { key: 'a', className: 'mcp-ui-link', href: authorizationUrl, target: '_blank', rel: 'noreferrer' }, t('openAuthorizationPage')),
            ]),
            status.lastError === undefined ? null : h('p', { key: 'error', className: 'mcp-ui-status-detail' }, status.lastError),
          ]
        }
        if (status.state === 'failed') {
          return [status.error === undefined ? null : h('p', { key: 'error', className: 'mcp-ui-status-detail', 'data-kind': 'error' }, status.error)]
        }
        if (status.state === 'conflict') {
          return [status.message === undefined ? null : h('p', { key: 'message', className: 'mcp-ui-status-detail', 'data-kind': 'error' }, status.message)]
        }
        return []
      }

      function taskSupportLabel(value) {
        switch (value) {
          case 'required': return t('taskSupportRequired')
          case 'optional': return t('taskSupportOptional')
          case 'forbidden': return t('taskSupportForbidden')
          default: return t('taskSupportUnspecified')
        }
      }

      function resourceEntry(item, key, template) {
        const uri = template ? item.uriTemplate : item.uri
        const title = typeof item.title === 'string' && item.title.trim() !== ''
          ? item.title
          : typeof item.name === 'string' && item.name.trim() !== '' ? item.name : ''
        const description = typeof item.description === 'string' && item.description.trim() !== '' ? item.description : ''
        const mime = typeof item.mimeType === 'string' ? item.mimeType : ''
        return h('div', { key, className: 'mcp-ui-resource-item' }, [
          h('div', { key: 'head', className: 'mcp-ui-resource-head' }, [
            h('code', { key: 'uri', className: 'mcp-ui-tool-name' }, String(uri)),
            mime === '' ? null : h('span', { key: 'mime', className: 'mcp-ui-badge' }, mime),
          ]),
          title === '' ? null : h('p', { key: 'name', className: 'mcp-ui-resource-name' }, title),
          description === '' ? null : h('p', { key: 'desc', className: 'mcp-ui-tool-desc' }, description),
        ])
      }

      function promptEntry(item, key) {
        const title = typeof item.title === 'string' && item.title.trim() !== '' ? item.title : ''
        const description = typeof item.description === 'string' && item.description.trim() !== '' ? item.description : ''
        const args = Array.isArray(item.arguments) ? item.arguments.filter(isRecord) : []
        const argText = args.map(arg => {
          const name = String(arg.name)
          const required = arg.required === true ? ' (' + t('promptArgumentRequired') + ')' : ''
          const detail = typeof arg.description === 'string' && arg.description.trim() !== '' ? ' — ' + arg.description : ''
          return name + required + detail
        }).join('; ')
        return h('div', { key, className: 'mcp-ui-resource-item' }, [
          h('code', { key: 'name', className: 'mcp-ui-tool-name' }, String(item.name)),
          title === '' || title === item.name ? null : h('p', { key: 'title', className: 'mcp-ui-resource-name' }, title),
          description === '' ? null : h('p', { key: 'desc', className: 'mcp-ui-tool-desc' }, description),
          argText === '' ? null : h('p', { key: 'args', className: 'mcp-ui-tool-desc' }, t('promptArgumentsLabel') + ' ' + argText),
        ])
      }

      if (props.view === 'summary') {
        return h('span', null, t('summary'))
      }

      const header = h('div', { className: 'mcp-ui-head', key: 'head' }, [
        h('div', { key: 'copy' }, props.standalone === true
          ? [
              snapshot.status === 'ready'
                ? h('p', { key: 'count', className: 'mcp-ui-meta' }, t('count', { count: entries.length }))
                : null,
            ]
          : [
              h('h3', { key: 'title', className: 'mcp-ui-title' }, t('title')),
              h('p', { key: 'desc', className: 'mcp-ui-desc' }, t('description')),
              snapshot.status === 'ready'
                ? h('p', { key: 'count', className: 'mcp-ui-meta' }, t('count', { count: entries.length }))
                : null,
            ]),
        h('div', { key: 'header-actions', className: 'mcp-ui-actions-row' }, [
          h('button', {
            key: 'import',
            type: 'button',
            className: 'mcp-ui-btn',
            disabled: snapshot.status !== 'ready' || saving,
            onClick: openImport,
          }, t('importConfig')),
          h('button', {
            key: 'export',
            type: 'button',
            className: 'mcp-ui-btn',
            disabled: snapshot.status !== 'ready' || saving,
            onClick: () => void openExport('json'),
          }, t('exportConfig')),
          h('button', {
            key: 'add',
            type: 'button',
            className: 'mcp-ui-btn mcp-ui-btn-primary',
            disabled: !writable || saving,
            onClick: startAdd,
          }, t('add')),
        ]),
      ])

      if (snapshot.status === 'loading') {
        return h('div', { className: 'mcp-ui-root' }, [
          h('style', { key: 'style' }, CSS),
          header,
          h('p', { className: 'mcp-ui-status', key: 'loading' }, t('loading')),
        ])
      }
      if (snapshot.status === 'unavailable') {
        return h('div', { className: 'mcp-ui-root' }, [
          h('style', { key: 'style' }, CSS),
          header,
          h('p', { className: 'mcp-ui-status', key: 'unavailable' }, t('unavailable')),
          snapshot.error === undefined ? null : h('p', { className: 'mcp-ui-hint', key: 'unavailable-detail' }, snapshot.error),
        ])
      }

      const noticeNode = notice === null ? null : h('div', {
        key: 'notice',
        className: 'mcp-ui-banner',
        'data-kind': notice.kind,
        role: notice.kind === 'error' ? 'alert' : 'status',
      }, notice.text)

      const readOnlyNotice = !writable
        ? h('div', { key: 'readonly', className: 'mcp-ui-banner', 'data-kind': 'error', role: 'status' }, t('readOnly'))
        : null

      const list = entries.length === 0
        ? h('div', { key: 'empty', className: 'mcp-ui-empty' }, [
            h('strong', { key: 'title' }, t('emptyTitle')),
            h('span', { key: 'hint' }, t('emptyHint')),
            h('button', {
              type: 'button',
              className: 'mcp-ui-btn mcp-ui-btn-primary',
              disabled: !writable || saving,
              onClick: startAdd,
            }, t('add')),
          ])
        : h('div', { key: 'list', className: 'mcp-ui-list' }, entries.map(([name, server]) => {
            const transport = isRecord(server) && server.transport === 'streamable-http' ? 'http' : 'stdio'
            const oauth = isRecord(server) && isRecord(server.oauth)
            const serverEnabled = !isRecord(server) || server.enabled !== false
            const runtimeEntry = isRecord(runtime[name]) ? runtime[name] : undefined
            const status = runtimeEntry !== undefined && isRecord(runtimeEntry.status)
              ? runtimeEntry.status
              : serverEnabled ? undefined : { state: 'disabled' }
            const tools = runtimeEntry !== undefined && Array.isArray(runtimeEntry.tools)
              ? runtimeEntry.tools.filter(tool => isRecord(tool) && typeof tool.name === 'string')
              : []
            const enabledToolCount = tools.filter(tool => tool.enabled !== false).length
            const action = pendingActions[name]
            const reconnecting = action === 'reconnect'
            const authorizing = action === 'authorize'
            const loggingOut = action === 'logout'
            const state = status === undefined ? undefined : status.state
            const authorizationInProgress = state === 'authorizing' && typeof status.authorizationUrl === 'string'
            const authorizationUrl = authorizationInProgress && /^https?:\/\//.test(status.authorizationUrl)
              ? status.authorizationUrl : undefined
            const canReconnect = state === 'connected' || state === 'reconnecting' || state === 'failed'
            const canAuthorize = state === 'connected' || state === 'failed'
              || (state === 'authorizing' && !authorizationInProgress)
            const canLogout = oauth && (state === 'connected' || state === 'failed' || state === 'reconnecting'
              || (state === 'authorizing' && !authorizationInProgress))
            const toolsId = 'mcp-ui-tools-' + name
            const resourcesId = 'mcp-ui-resources-' + name
            const resourceView = isRecord(resourceViews[name]) ? resourceViews[name] : {}
            const resourcesOpen = resourceView.open === true
            const resourceEntries = Array.isArray(resourceView.resources) ? resourceView.resources : []
            const resourceTemplateEntries = Array.isArray(resourceView.resourceTemplates) ? resourceView.resourceTemplates : []
            const promptsId = 'mcp-ui-prompts-' + name
            const promptView = isRecord(promptViews[name]) ? promptViews[name] : {}
            const promptsOpen = promptView.open === true
            const promptEntries = Array.isArray(promptView.prompts) ? promptView.prompts : []
            return h('article', { key: name, className: 'mcp-ui-card', 'data-enabled': serverEnabled }, [
              h('div', { key: 'head', className: 'mcp-ui-card-head' }, [
                h('code', { key: 'name', className: 'mcp-ui-name' }, name),
                h('label', { key: 'enabled', className: 'mcp-ui-check mcp-ui-server-toggle' }, [
                  h('input', {
                    key: 'box',
                    type: 'checkbox',
                    id: 'mcp-ui-server-enabled-' + name,
                    checked: serverEnabled,
                    disabled: !writable || saving,
                    'aria-label': t(serverEnabled ? 'disableServer' : 'enableServer') + ' ' + name,
                    onChange: () => void toggleServerEnabled(name),
                  }),
                  h('span', { key: 'text' }, t(serverEnabled ? 'serverEnabled' : 'serverDisabled')),
                ]),
                h('span', { key: 'transport', className: 'mcp-ui-badge' }, t(transport === 'http' ? 'transportHttp' : 'transportStdio')),
                oauth ? h('span', { key: 'oauth', className: 'mcp-ui-badge mcp-ui-badge-accent' }, 'OAuth') : null,
                h('div', { key: 'actions', className: 'mcp-ui-actions' }, [
                  h('button', {
                    key: 'edit',
                    type: 'button',
                    className: 'mcp-ui-btn',
                    disabled: !writable || saving,
                    onClick: () => startEdit(name),
                  }, t('edit')),
                  h('button', {
                    key: 'remove',
                    type: 'button',
                    className: 'mcp-ui-btn mcp-ui-btn-danger',
                    disabled: !writable || saving,
                    onClick: () => { setPendingRemove(name); setPendingLogout(null); setNotice(null) },
                  }, t('remove')),
                ]),
              ]),
              h('p', { key: 'target', className: 'mcp-ui-target' }, serverTarget(server)),
              status === undefined ? null : h('div', { key: 'status', className: 'mcp-ui-status-row', 'data-state': status.state }, [
                h('span', { key: 'dot', className: 'mcp-ui-status-dot', 'aria-hidden': true }),
                h('span', { key: 'label', className: 'mcp-ui-status-label' }, statusLabel(status)),
                status.state === 'connected' ? h('span', { key: 'count' }, t('toolsCount', { count: status.tools })) : null,
              ]),
              ...(status === undefined ? [] : statusDetails(status, authorizationUrl)),
              h('div', { key: 'operations', className: 'mcp-ui-tool-actions' }, [
                h('button', {
                  key: 'tools',
                  type: 'button',
                  className: 'mcp-ui-btn',
                  'aria-expanded': openTools[name] === true,
                  'aria-controls': toolsId,
                  onClick: () => toggleTools(name),
                }, t(openTools[name] === true ? 'hideTools' : 'viewTools')),
                h('button', {
                  key: 'resources',
                  type: 'button',
                  className: 'mcp-ui-btn',
                  'aria-expanded': resourcesOpen,
                  'aria-controls': resourcesId,
                  onClick: () => toggleResources(name),
                }, t(resourcesOpen ? 'hideResources' : 'viewResources')),
                h('button', {
                  key: 'prompts',
                  type: 'button',
                  className: 'mcp-ui-btn',
                  'aria-expanded': promptsOpen,
                  'aria-controls': promptsId,
                  onClick: () => togglePrompts(name),
                }, t(promptsOpen ? 'hidePrompts' : 'viewPrompts')),
                h('button', {
                  key: 'reconnect',
                  type: 'button',
                  className: 'mcp-ui-btn',
                  disabled: saving || reconnecting || !canReconnect,
                  onClick: () => void runAction('reconnect', name),
                }, reconnecting ? t('reconnectingButton') : t('reconnectButton')),
                oauth ? h('button', {
                  key: 'authorize',
                  type: 'button',
                  className: 'mcp-ui-btn',
                  disabled: saving || authorizing || !canAuthorize,
                  onClick: () => void runAction('authorize', name),
                }, authorizing ? t('authorizingButton') : t('authorizeButton')) : null,
                oauth ? h('button', {
                  key: 'logout',
                  type: 'button',
                  className: 'mcp-ui-btn',
                  disabled: saving || loggingOut || !canLogout,
                  onClick: () => { setPendingLogout(name); setPendingRemove(null); setNotice(null) },
                }, loggingOut ? t('loggingOutButton') : t('logoutButton')) : null,
                oauth ? h('span', { key: 'authorize-hint', className: 'mcp-ui-hint' }, t('authorizeHint')) : null,
              ]),
              openTools[name] === true ? (tools.length === 0
                ? h('p', { key: 'tools', id: toolsId, className: 'mcp-ui-tool-empty' }, t('toolsEmpty'))
                : h('div', { key: 'tools', id: toolsId, className: 'mcp-ui-tool-list' }, [
                    h('div', { key: 'title-row', className: 'mcp-ui-tool-list-head' }, [
                      h('p', { key: 'title', className: 'mcp-ui-section-title' }, t('toolsTitle')),
                      h('p', { key: 'summary', className: 'mcp-ui-section-title' },
                        t('toolsEnabledSummary', { enabled: enabledToolCount, total: tools.length })),
                    ]),
                    ...tools.map(tool => {
                      const toolEnabled = tool.enabled !== false
                      const rawName = typeof tool.rawName === 'string' ? tool.rawName : tool.name
                      const detailKey = name + '\u0000' + tool.name
                      const detailsOpen = openToolDetails[detailKey] === true
                      const detailsId = toolsId + '-' + tool.name
                      const schema = isRecord(tool.inputSchema) ? tool.inputSchema : undefined
                      return h('div', {
                        key: tool.name,
                        className: 'mcp-ui-tool-item',
                        'data-enabled': toolEnabled,
                      }, [
                        h('div', { key: 'head', className: 'mcp-ui-tool-head' }, [
                          h('code', { key: 'name', className: 'mcp-ui-tool-name' }, tool.name),
                          h('div', { key: 'controls', className: 'mcp-ui-tool-controls' }, [
                            h('label', { key: 'enable', className: 'mcp-ui-check mcp-ui-tool-check' }, [
                              h('input', {
                                key: 'box',
                                type: 'checkbox',
                                id: 'mcp-ui-tool-enabled-' + tool.name,
                                checked: toolEnabled,
                                disabled: saving || !writable,
                                'aria-label': (toolEnabled ? t('toolDisable') : t('toolEnable')) + ' ' + tool.name,
                                onChange: () => void toggleToolEnabled(name, rawName, toolEnabled),
                              }),
                              h('span', { key: 'text' }, t(toolEnabled ? 'toolEnabled' : 'toolDisabled')),
                            ]),
                            h('button', {
                              key: 'copy',
                              type: 'button',
                              className: 'mcp-ui-btn mcp-ui-btn-small',
                              onClick: () => void copyToolName(tool.name),
                            }, t(copiedTool === tool.name ? 'copiedToolName' : 'copyToolName')),
                            h('button', {
                              key: 'details',
                              type: 'button',
                              className: 'mcp-ui-btn mcp-ui-btn-small',
                              'aria-expanded': detailsOpen,
                              'aria-controls': detailsId,
                              onClick: () => toggleToolDetails(detailKey),
                            }, t(detailsOpen ? 'hideToolDetails' : 'toolDetails')),
                          ]),
                        ]),
                        typeof tool.description === 'string' && tool.description.trim() !== ''
                          ? h('p', { key: 'desc', className: 'mcp-ui-tool-desc' }, tool.description)
                          : null,
                        detailsOpen ? h('div', { key: 'detail', id: detailsId, className: 'mcp-ui-tool-detail' }, [
                          h('dl', { key: 'meta', className: 'mcp-ui-tool-meta' }, [
                            h('div', { key: 'timeout' }, [
                              h('dt', { key: 'dt' }, t('toolTimeout')),
                              h('dd', { key: 'dd' }, typeof tool.timeoutMs === 'number' ? tool.timeoutMs + ' ms' : '—'),
                            ]),
                            h('div', { key: 'task' }, [
                              h('dt', { key: 'dt' }, t('taskSupport')),
                              h('dd', { key: 'dd' }, taskSupportLabel(tool.taskSupport)),
                            ]),
                          ]),
                          h('p', { key: 'schema-title', className: 'mcp-ui-section-title' }, t('inputSchema')),
                          schema === undefined
                            ? h('p', { key: 'schema-empty', className: 'mcp-ui-hint' }, t('inputSchemaEmpty'))
                            : h('pre', { key: 'schema', className: 'mcp-ui-tool-schema' }, JSON.stringify(schema, null, 2)),
                        ]) : null,
                      ])
                    }),
                  ])) : null,
              resourcesOpen ? h('div', { key: 'resources', id: resourcesId, className: 'mcp-ui-tool-list' }, [
                h('div', { key: 'title-row', className: 'mcp-ui-tool-list-head' }, [
                  h('p', { key: 'title', className: 'mcp-ui-section-title' }, t('resourcesPanelTitle')),
                  h('button', {
                    key: 'refresh',
                    type: 'button',
                    className: 'mcp-ui-btn mcp-ui-btn-small',
                    disabled: resourceView.loading === true,
                    onClick: () => void loadResources(name),
                  }, t('resourcesRefresh')),
                ]),
                h('p', { key: 'hint', className: 'mcp-ui-hint' }, t('resourcesHint')),
                resourceView.loading === true
                  ? h('p', { key: 'loading', className: 'mcp-ui-tool-empty' }, t('resourcesLoading'))
                  : resourceView.error !== undefined && resourceView.error !== null
                    ? h('p', { key: 'error', className: 'mcp-ui-error', role: 'alert' }, resourceView.error)
                    : resourceView.loaded === true
                      ? (resourceEntries.length === 0 && resourceTemplateEntries.length === 0
                        ? h('p', { key: 'empty', className: 'mcp-ui-tool-empty' }, t('resourcesEmpty'))
                        : [
                            h('div', { key: 'resources-section', className: 'mcp-ui-resource-section' }, [
                              h('p', { key: 'title', className: 'mcp-ui-section-title' },
                                t('resourcesTitle') + ' · ' + t('resourcesCount', { count: resourceEntries.length })),
                              resourceEntries.length === 0
                                ? h('p', { key: 'empty', className: 'mcp-ui-tool-empty' }, t('resourcesNoResources'))
                                : h('div', { key: 'list', className: 'mcp-ui-resource-list' },
                                  resourceEntries.map((item, index) => resourceEntry(item, 'resource-' + index, false))),
                            ]),
                            h('div', { key: 'templates-section', className: 'mcp-ui-resource-section' }, [
                              h('p', { key: 'title', className: 'mcp-ui-section-title' },
                                t('resourceTemplatesTitle') + ' · ' + t('resourcesCount', { count: resourceTemplateEntries.length })),
                              resourceTemplateEntries.length === 0
                                ? h('p', { key: 'empty', className: 'mcp-ui-tool-empty' }, t('resourcesNoTemplates'))
                                : h('div', { key: 'list', className: 'mcp-ui-resource-list' },
                                  resourceTemplateEntries.map((item, index) => resourceEntry(item, 'template-' + index, true))),
                            ]),
                          ])
                      : null,
              ]) : null,
              promptsOpen ? h('div', { key: 'prompts', id: promptsId, className: 'mcp-ui-tool-list' }, [
                h('div', { key: 'title-row', className: 'mcp-ui-tool-list-head' }, [
                  h('p', { key: 'title', className: 'mcp-ui-section-title' },
                    t('promptsTitle') + ' · ' + t('promptsCount', { count: promptEntries.length })),
                  h('button', {
                    key: 'refresh',
                    type: 'button',
                    className: 'mcp-ui-btn mcp-ui-btn-small',
                    disabled: promptView.loading === true,
                    onClick: () => void loadPrompts(name),
                  }, t('promptsRefresh')),
                ]),
                h('p', { key: 'hint', className: 'mcp-ui-hint' }, t('promptsHint')),
                promptView.loading === true
                  ? h('p', { key: 'loading', className: 'mcp-ui-tool-empty' }, t('promptsLoading'))
                  : promptView.error !== undefined && promptView.error !== null
                    ? h('p', { key: 'error', className: 'mcp-ui-error', role: 'alert' }, promptView.error)
                    : promptView.loaded === true
                      ? (promptEntries.length === 0
                        ? h('p', { key: 'empty', className: 'mcp-ui-tool-empty' }, t('promptsEmpty'))
                        : h('div', { key: 'list', className: 'mcp-ui-resource-list' },
                          promptEntries.map((item, index) => promptEntry(item, 'prompt-' + index))))
                      : null,
              ]) : null,
              pendingRemove === name ? h('div', { key: 'confirm', className: 'mcp-ui-confirm' }, [
                h('span', { key: 'text' }, [t('removeConfirm', { name }), ' ', t('removeHint')]),
                h('button', {
                  key: 'confirm',
                  type: 'button',
                  className: 'mcp-ui-btn mcp-ui-btn-danger',
                  disabled: saving,
                  onClick: () => void removeServer(name),
                }, t('remove')),
                h('button', {
                  key: 'cancel',
                  type: 'button',
                  className: 'mcp-ui-btn',
                  disabled: saving,
                  onClick: () => setPendingRemove(null),
                }, t('cancel')),
              ]) : null,
              pendingLogout === name ? h('div', { key: 'logout-confirm', className: 'mcp-ui-confirm' }, [
                h('span', { key: 'text' }, [t('logoutConfirm', { name }), ' ', t('logoutHint')]),
                h('button', {
                  key: 'confirm',
                  type: 'button',
                  className: 'mcp-ui-btn mcp-ui-btn-danger',
                  disabled: saving || loggingOut,
                  onClick: () => { setPendingLogout(null); void runAction('logout', name) },
                }, t('logoutConfirmButton')),
                h('button', {
                  key: 'cancel',
                  type: 'button',
                  className: 'mcp-ui-btn',
                  disabled: saving || loggingOut,
                  onClick: () => setPendingLogout(null),
                }, t('cancel')),
              ]) : null,
            ])
          }))

      function editorNode() {
        if (editor === null) return null
        const d = editor.draft
        const e = editor.errors
        const isHttp = d.transport === 'streamable-http'
        const set = patch => updateDraft(patch)
        return h('section', { key: 'editor', className: 'mcp-ui-editor', 'aria-labelledby': 'mcp-ui-editor-title' }, [
          h('div', { key: 'head', className: 'mcp-ui-editor-head' }, [
            h('h3', { key: 'title', id: 'mcp-ui-editor-title', className: 'mcp-ui-editor-title' }, t(editor.mode === 'add' ? 'addTitle' : 'editTitle')),
            h('button', { key: 'cancel', type: 'button', className: 'mcp-ui-btn', disabled: saving, onClick: cancelEditor }, t('cancel')),
          ]),
          h('div', { key: 'grid', className: 'mcp-ui-grid' }, [
            h(Field, { key: 'name', id: 'mcp-ui-name', label: t('name'), hint: t('nameHint'), error: e.name },
              h('input', { id: 'mcp-ui-name', className: 'mcp-ui-input', value: d.name, disabled: saving, onChange: event => set({ name: event.target.value }) })),
            h(Field, { key: 'transport', id: 'mcp-ui-transport', label: t('transport') },
              h('select', {
                id: 'mcp-ui-transport', className: 'mcp-ui-input', value: d.transport, disabled: saving,
                onChange: event => set({ transport: event.target.value }),
              }, [
                h('option', { key: 'stdio', value: 'stdio' }, t('transportStdio')),
                h('option', { key: 'http', value: 'streamable-http' }, t('transportHttp')),
              ])),
            isHttp
              ? h(TextInput, { key: 'url', id: 'mcp-ui-url', label: t('url'), error: e.url, value: d.url, disabled: saving, onChange: value => set({ url: value }) })
              : h(TextInput, { key: 'command', id: 'mcp-ui-command', label: t('command'), hint: t('commandHint'), error: e.command, value: d.command, disabled: saving, onChange: value => set({ command: value }) }),
            isHttp
              ? h(TextInput, { key: 'headers', id: 'mcp-ui-headers', label: t('headers'), hint: t('headersHint'), error: e.headers, value: d.headersText, disabled: saving, textarea: true, onChange: value => set({ headersText: value }) })
              : h(TextInput, { key: 'args', id: 'mcp-ui-args', label: t('args'), hint: t('argsHint'), value: d.argsText, disabled: saving, textarea: true, onChange: value => set({ argsText: value }) }),
            isHttp ? null : h(TextInput, { key: 'cwd', id: 'mcp-ui-cwd', label: t('cwd'), value: d.cwd, disabled: saving, onChange: value => set({ cwd: value }) }),
            isHttp ? null : h(TextInput, { key: 'env', id: 'mcp-ui-env', label: t('env'), hint: t('envHint'), error: e.env, value: d.envText, disabled: saving, textarea: true, onChange: value => set({ envText: value }) }),
            isHttp ? h('div', { key: 'oauth', className: 'mcp-ui-field mcp-ui-field-wide' }, [
              h('label', { key: 'enable', className: 'mcp-ui-check' }, [
                h('input', { key: 'box', id: 'mcp-ui-oauth-enabled', type: 'checkbox', checked: d.oauthEnabled, disabled: saving, onChange: event => set({ oauthEnabled: event.target.checked }) }),
                h('span', { key: 'text' }, t('oauthEnable')),
              ]),
              h('p', { key: 'hint', className: 'mcp-ui-hint' }, t('oauthHint')),
              e.oauth === undefined ? null : h('p', { key: 'error', className: 'mcp-ui-error', role: 'alert' }, e.oauth),
              d.oauthEnabled ? h('div', { key: 'fields', className: 'mcp-ui-grid' }, [
                h(TextInput, { key: 'scope', id: 'mcp-ui-oauth-scope', label: t('oauthScope'), value: d.oauthScope, disabled: saving, onChange: value => set({ oauthScope: value }) }),
                h(TextInput, { key: 'client', id: 'mcp-ui-oauth-client', label: t('oauthClientId'), value: d.oauthClientId, disabled: saving, onChange: value => set({ oauthClientId: value }) }),
                h(Field, { key: 'registration', id: 'mcp-ui-oauth-registration', label: t('oauthClientRegistration'), hint: t('oauthClientRegistrationHint') },
                  h('select', {
                    id: 'mcp-ui-oauth-registration', className: 'mcp-ui-input', value: d.oauthClientRegistration, disabled: saving,
                    onChange: event => set({ oauthClientRegistration: event.target.value }),
                  }, [
                    h('option', { key: 'auto', value: 'auto' }, 'auto'),
                    h('option', { key: 'cimd', value: 'cimd' }, 'cimd'),
                    h('option', { key: 'dcr', value: 'dcr' }, 'dcr'),
                  ])),
                h(TextInput, { key: 'metadata', id: 'mcp-ui-oauth-metadata', label: t('oauthClientMetadataUrl'), hint: t('oauthClientMetadataUrlHint'), error: e.oauthClientMetadataUrl, value: d.oauthClientMetadataUrl, disabled: saving, onChange: value => set({ oauthClientMetadataUrl: value }) }),
              ]) : null,
            ]) : null,
          ]),
          h('details', { key: 'advanced', className: 'mcp-ui-advanced' }, [
            h('summary', { key: 'summary' }, t('advanced')),
            h('div', { key: 'body', className: 'mcp-ui-section' }, [
              h('p', { key: 'timeouts', className: 'mcp-ui-section-title' }, t('timeouts')),
              h('div', { key: 'timeout-grid', className: 'mcp-ui-grid' }, [
                h(TextInput, { key: 'tool', id: 'mcp-ui-tool-timeout', label: t('toolCallTimeout'), error: e.toolCallTimeoutMs, value: d.toolCallTimeoutMs, disabled: saving, onChange: value => set({ toolCallTimeoutMs: value }) }),
                h(TextInput, { key: 'elic', id: 'mcp-ui-elic-timeout', label: t('elicitationTimeout'), error: e.elicitationTimeoutMs, value: d.elicitationTimeoutMs, disabled: saving, onChange: value => set({ elicitationTimeoutMs: value }) }),
                h(TextInput, { key: 'question', id: 'mcp-ui-question-timeout', label: t('elicitationQuestionTimeout'), error: e.elicitationQuestionTimeoutMs, value: d.elicitationQuestionTimeoutMs, disabled: saving, onChange: value => set({ elicitationQuestionTimeoutMs: value }) }),
              ]),
              h('p', { key: 'reconnect', className: 'mcp-ui-section-title' }, t('reconnect')),
              h('label', { key: 'reconnect-toggle', className: 'mcp-ui-check' }, [
                h('input', { key: 'box', id: 'mcp-ui-reconnect-enabled', type: 'checkbox', checked: d.reconnectEnabled, disabled: saving, onChange: event => set({ reconnectEnabled: event.target.checked }) }),
                h('span', { key: 'text' }, t('reconnectEnabled')),
              ]),
              h('div', { key: 'reconnect-grid', className: 'mcp-ui-grid' }, [
                h(TextInput, { key: 'initial', id: 'mcp-ui-reconnect-initial', label: t('reconnectInitialDelay'), error: e.reconnectInitialDelayMs, value: d.reconnectInitialDelayMs, disabled: saving, onChange: value => set({ reconnectInitialDelayMs: value }) }),
                h(TextInput, { key: 'max', id: 'mcp-ui-reconnect-max', label: t('reconnectMaxDelay'), error: e.reconnectMaxDelayMs, value: d.reconnectMaxDelayMs, disabled: saving, onChange: value => set({ reconnectMaxDelayMs: value }) }),
                h(TextInput, { key: 'attempts', id: 'mcp-ui-reconnect-attempts', label: t('reconnectMaxAttempts'), error: e.reconnectMaxAttempts, value: d.reconnectMaxAttempts, disabled: saving, onChange: value => set({ reconnectMaxAttempts: value }) }),
              ]),
              isHttp && d.oauthEnabled ? h('div', { key: 'oauth-timeouts', className: 'mcp-ui-grid' }, [
                h(TextInput, { key: 'request', id: 'mcp-ui-oauth-request', label: t('oauthRequestTimeout'), error: e.oauthRequestTimeoutMs, value: d.oauthRequestTimeoutMs, disabled: saving, onChange: value => set({ oauthRequestTimeoutMs: value }) }),
                h(TextInput, { key: 'authorization', id: 'mcp-ui-oauth-auth', label: t('oauthAuthorizationTimeout'), error: e.oauthAuthorizationTimeoutMs, value: d.oauthAuthorizationTimeoutMs, disabled: saving, onChange: value => set({ oauthAuthorizationTimeoutMs: value }) }),
              ]) : null,
            ]),
          ]),
          h('div', { key: 'actions', className: 'mcp-ui-actions-row' }, [
            h('button', { key: 'save', type: 'button', className: 'mcp-ui-btn mcp-ui-btn-primary', disabled: saving || !writable, onClick: () => void saveEditor() }, saving ? t('saving') : t('save')),
            h('button', { key: 'cancel', type: 'button', className: 'mcp-ui-btn', disabled: saving, onClick: cancelEditor }, t('cancel')),
          ]),
        ])
      }

      function transferNode() {
        if (transfer === null) return null
        if (transfer.mode === 'export') {
          const format = transfer.format
          return h('section', { key: 'transfer', className: 'mcp-ui-editor mcp-ui-transfer', 'aria-labelledby': 'mcp-ui-transfer-title' }, [
            h('div', { key: 'head', className: 'mcp-ui-editor-head' }, [
              h('h3', { key: 'title', id: 'mcp-ui-transfer-title', className: 'mcp-ui-editor-title' }, t('transferExportTitle')),
              h('button', { key: 'close', type: 'button', className: 'mcp-ui-btn', onClick: closeTransfer }, t('close')),
            ]),
            h('div', { key: 'format', className: 'mcp-ui-actions-row' }, [
              h('span', { key: 'label', className: 'mcp-ui-label' }, t('exportFormat')),
              h('button', {
                key: 'json', type: 'button',
                className: 'mcp-ui-btn' + (format === 'json' ? ' mcp-ui-btn-primary' : ''),
                disabled: transfer.loading, onClick: () => void openExport('json'),
              }, 'JSON'),
              h('button', {
                key: 'yaml', type: 'button',
                className: 'mcp-ui-btn' + (format === 'yaml' ? ' mcp-ui-btn-primary' : ''),
                disabled: transfer.loading, onClick: () => void openExport('yaml'),
              }, 'YAML'),
            ]),
            h('p', { key: 'hint', className: 'mcp-ui-hint' }, t('exportHint')),
            transfer.loading ? h('p', { key: 'loading', className: 'mcp-ui-status' }, t('exportLoading')) : null,
            transfer.error === null || transfer.error === undefined
              ? null
              : h('p', { key: 'error', className: 'mcp-ui-error', role: 'alert' }, transfer.error),
            transfer.loading ? null : h('textarea', {
              key: 'text',
              id: 'mcp-ui-transfer-text',
              className: 'mcp-ui-input mcp-ui-transfer-text',
              readOnly: true,
              value: transfer.text,
              'aria-label': t('transferExportTitle'),
            }),
            transfer.loading ? null : h('div', { key: 'actions', className: 'mcp-ui-actions-row' }, [
              h('button', {
                key: 'copy', type: 'button', className: 'mcp-ui-btn', onClick: () => void copyTransfer(),
              }, t(transfer.copied === true ? 'configCopied' : 'copyConfig')),
              h('button', {
                key: 'download', type: 'button', className: 'mcp-ui-btn', onClick: downloadTransfer,
              }, t('downloadConfig') + ' ' + (format === 'yaml' ? '.yaml' : '.json')),
            ]),
          ])
        }

        const format = transfer.format || 'auto'
        const mode = transfer.importMode || 'merge'
        return h('section', { key: 'transfer', className: 'mcp-ui-editor mcp-ui-transfer', 'aria-labelledby': 'mcp-ui-transfer-title' }, [
          h('div', { key: 'head', className: 'mcp-ui-editor-head' }, [
            h('h3', { key: 'title', id: 'mcp-ui-transfer-title', className: 'mcp-ui-editor-title' }, t('transferImportTitle')),
            h('button', { key: 'close', type: 'button', className: 'mcp-ui-btn', disabled: transfer.busy, onClick: closeTransfer }, t('close')),
          ]),
          h('p', { key: 'hint', className: 'mcp-ui-hint' }, t('importHint')),
          h('div', { key: 'options', className: 'mcp-ui-grid' }, [
            h(Field, { key: 'format', id: 'mcp-ui-import-format', label: t('importFormat') },
              h('select', {
                id: 'mcp-ui-import-format', className: 'mcp-ui-input', value: format, disabled: transfer.busy,
                onChange: event => updateTransfer({ format: event.target.value }),
              }, [
                h('option', { key: 'auto', value: 'auto' }, t('importFormatAuto')),
                h('option', { key: 'json', value: 'json' }, 'JSON'),
                h('option', { key: 'yaml', value: 'yaml' }, 'YAML'),
              ])),
            h(Field, { key: 'mode', id: 'mcp-ui-import-mode', label: t('importMode'), hint: t('importModeHint') },
              h('select', {
                id: 'mcp-ui-import-mode', className: 'mcp-ui-input', value: mode, disabled: transfer.busy,
                onChange: event => updateTransfer({ importMode: event.target.value }),
              }, [
                h('option', { key: 'merge', value: 'merge' }, t('importModeMerge')),
                h('option', { key: 'replace', value: 'replace' }, t('importModeReplace')),
              ])),
          ]),
          h('label', { key: 'file', className: 'mcp-ui-btn mcp-ui-transfer-file' }, [
            t('importFile'),
            h('input', {
              key: 'file-input', type: 'file', accept: '.json,.yaml,.yml,application/json,text/yaml,application/yaml',
              disabled: transfer.busy, onChange: event => void chooseImportFile(event), style: { display: 'none' },
            }),
          ]),
          h('textarea', {
            key: 'text',
            id: 'mcp-ui-transfer-text',
            className: 'mcp-ui-input mcp-ui-transfer-text',
            value: transfer.text,
            placeholder: t('importPlaceholder'),
            disabled: transfer.busy,
            spellCheck: false,
            onChange: event => updateTransfer({ text: event.target.value }),
          }),
          transfer.error === null || transfer.error === undefined
            ? null
            : h('p', { key: 'error', className: 'mcp-ui-error', role: 'alert' }, transfer.error),
          h('div', { key: 'actions', className: 'mcp-ui-actions-row' }, [
            h('button', {
              key: 'import', type: 'button', className: 'mcp-ui-btn mcp-ui-btn-primary',
              disabled: transfer.busy, onClick: () => void submitImport(),
            }, transfer.busy ? t('importBusy') : t('importSubmit')),
            h('button', { key: 'close', type: 'button', className: 'mcp-ui-btn', disabled: transfer.busy, onClick: closeTransfer }, t('close')),
          ]),
        ])
      }

      return h('div', { className: 'mcp-ui-root' }, [
        h('style', { key: 'style' }, CSS),
        header,
        noticeNode,
        readOnlyNotice,
        transferNode(),
        editorNode(),
        list,
      ])
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }))
        const t = typeof ctx.locale.bind === 'function' ? ctx.locale.bind(NS) : (key, params) => translate(undefined, key, params)
        const configForm = createRemoteConfigForm()
        ctx.effect(() => () => configForm.dispose())
        function McpConnectorSettingsPage(props) {
          return h(ServerManager, { ...props, configForm })
        }
        function McpConnectorPage(props) {
          return h('div', { className: 'mcp-ui-page' }, [
            h('div', { key: 'content', className: 'mcp-ui-page-inner' }, [
              h('header', { key: 'head', className: 'mcp-ui-page-head', 'data-window-drag': true }, [
                h('h1', { key: 'title', className: 'mcp-ui-page-title' }, t('pageTitle')),
                h('p', { key: 'desc', className: 'mcp-ui-page-desc' }, t('pageDescription')),
              ]),
              h(ServerManager, { key: 'manager', ...props, configForm, standalone: true }),
            ]),
          ])
        }
        function McpConnectorIcon(props) {
          const size = typeof props.size === 'number' ? props.size : 16
          return h('svg', {
            width: size,
            height: size,
            viewBox: '0 0 24 24',
            fill: 'none',
            'aria-hidden': true,
          }, [
            h('path', {
              key: 'mark',
              d: 'M5 19V9.6C5 6.7 6.9 4.7 9.4 4.7c1.6 0 2.6 1.3 2.6 3.5 0-2.2 1-3.5 2.6-3.5C17.1 4.7 19 6.7 19 9.6V19',
              stroke: 'currentColor',
              strokeWidth: 2.2,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
            }),
            h('circle', { key: 'left', cx: 5, cy: 19, r: 1.5, fill: 'currentColor' }),
            h('circle', { key: 'right', cx: 19, cy: 19, r: 1.5, fill: 'currentColor' }),
          ])
        }
        ctx.effect(() => ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: ROW_KEY,
          locale: NS,
        }, McpConnectorSettingsPage)))
        ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
        }, McpConnectorPage)))
        ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 30,
          locale: NS,
          label: () => t('sidebarLabel'),
        }, McpConnectorIcon)))
      },
    }
  },
})
