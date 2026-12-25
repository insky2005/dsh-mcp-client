# dsh-mcp-client 本地开发 / 本地安装快捷指令
# 文档：docs/local-development.md    用法：make help

SHELL := /bin/sh
.DEFAULT_GOAL := help

REPO := $(abspath $(dir $(lastword $(MAKEFILE_LIST))))
CORE := @insky2005/mcp-client-core
ADAPTER := @insky2005/dsh-mcp-client
NPM ?= npm
VERSION := $(shell node -p "require('$(REPO)/packages/mcp-client-core/package.json').version")
# 只对 make 的子进程生效；本机 ~/.npm 缓存权限异常时（EPERM）也能跑。
npm_config_cache ?= $(REPO)/.npm-cache
export npm_config_cache
CORE_TGZ := $(REPO)/dist/insky2005-mcp-client-core-$(VERSION).tgz
ADAPTER_TGZ := $(REPO)/dist/insky2005-dsh-mcp-client-$(VERSION).tgz

# 有全局 dsh 就用它；没有时（macOS Desktop）自动退回 Desktop 内置的 CLI。
HAVE_DSH := $(shell command -v dsh >/dev/null 2>&1 && echo yes)
HAVE_DESKTOP_DSH := $(shell test -f "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" && echo yes)
ifeq ($(HAVE_DSH),yes)
DSH ?= dsh
else ifeq ($(HAVE_DESKTOP_DSH),yes)
DSH ?= ELECTRON_RUN_AS_NODE=1 "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" "/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js"
else
DSH ?= dsh
endif

# 这台 Mac 的 pnpm shim（dsh plugin 会把参数转发给 pnpm）。没有这个目录也没关系，按需从 PATH 提供 pnpm。
ifeq ($(wildcard $(REPO)/../.dsh-local-test/bin/pnpm),)
else
export PATH := $(REPO)/../.dsh-local-test/bin:$(PATH)
endif

DSH_HOME ?= $(HOME)/.dsh
PROFILE ?= mcpdev
PROFILE_DIR := $(DSH_HOME)/profiles/$(PROFILE)

.PHONY: help install-deps build build-core build-adapter typecheck test accept-core check-lib check \
	pack pack-core use-packed-core use-workspace-core resolve-core \
	profile-init profile-status install-local link-local remove-local clean

help:
	@printf '%s\n' '可用目标：'
	@printf '%s\n' '  make install-deps       根目录 npm install（建 workspace 链接）'
	@printf '%s\n' '  make build-core         只构建 core（tsc → packages/mcp-client-core/lib）'
	@printf '%s\n' '  make build              构建 core → adapter'
	@printf '%s\n' '  make typecheck          根目录 typecheck（会先构建 core）'
	@printf '%s\n' '  make test               根目录测试'
	@printf '%s\n' '  make accept-core        空目录只装 core tarball 的验收'
	@printf '%s\n' '  make check-lib          build 后检查已提交的 lib 是否与 src 一致'
	@printf '%s\n' '  make check              typecheck + test + accept-core'
	@printf '%s\n' '  make pack               构建并把 core/adapter 的 tgz 打进 dist/'
	@printf '%s\n' '  make use-packed-core    把 dist 里的 core tgz 装进 adapter（--no-save，临时）'
	@printf '%s\n' '  make use-workspace-core 删掉上面的 core 副本，恢复 workspace 符号链接'
	@printf '%s\n' '  make resolve-core       打印 adapter 当前解析到的 core 路径'
	@printf '%s\n' '  make profile-init      初始化 profile（默认 mcpdev）'
	@printf '%s\n' '  make profile-status     看该 profile 的 adapter 依赖与 bundle 状态'
	@printf '%s\n' '  make install-local      pack → 写 core override → 安装 adapter tarball'
	@printf '%s\n' '  make link-local         用 link: 指向本仓库 adapter 目录（源码直连）'
	@printf '%s\n' '  make remove-local       从 profile 移除 adapter'
	@printf '%s\n' '  make clean              删除 dist/'
	@printf '\n'
	@printf '当前：PROFILE=%s  DSH_HOME=%s  VERSION=%s\n' '$(PROFILE)' '$(DSH_HOME)' '$(VERSION)'

install-deps:
	$(NPM) install

build-core:
	$(NPM) run build --workspace $(CORE)

build-adapter: build-core
	$(NPM) run build --workspace $(ADAPTER)

build:
	$(NPM) run build

typecheck:
	$(NPM) run typecheck

test:
	$(NPM) test

accept-core:
	$(NPM) run accept:core

check-lib:
	$(NPM) run check:lib

check: typecheck test accept-core check-lib

pack: build
	$(NPM) pack --workspace $(CORE) --pack-destination dist
	$(NPM) pack --workspace $(ADAPTER) --pack-destination dist
	@ls -l '$(CORE_TGZ)' '$(ADAPTER_TGZ)'

pack-core: build-core
	$(NPM) pack --workspace $(CORE) --pack-destination dist

use-packed-core: pack-core
	$(NPM) install --workspace $(ADAPTER) --no-save '$(CORE_TGZ)'
	@$(MAKE) --no-print-directory resolve-core

use-workspace-core:
	rm -rf packages/dsh-mcp-client/node_modules/@insky2005/mcp-client-core
	@$(MAKE) --no-print-directory resolve-core

resolve-core:
	@cd packages/dsh-mcp-client && node --input-type=module -e "console.log(import.meta.resolve('$(CORE)'))"

profile-init:
	$(DSH) plugin --profile $(PROFILE) list

profile-status:
	@node -e "const p=require(process.argv[1]); const d=p.dependencies?.[process.argv[2]] ?? '(not installed)'; console.log('dependency:', d); console.log('bundles:', (p.dsh?.profile?.bundles ?? []).join(', ')); console.log('installed:', (p.dsh?.profile?.bundles ?? []).includes(process.argv[2]) ? 'yes in bundles list' : 'no')" '$(PROFILE_DIR)/package.json' '$(ADAPTER)'
	@printf 'override: '; grep -n "$(CORE)" '$(PROFILE_DIR)/pnpm-workspace.yaml' 2>/dev/null || echo '(none)'

install-local: pack
	$(DSH) plugin --profile $(PROFILE) list
	node scripts/set-profile-core-override.mjs '$(PROFILE)' '$(CORE_TGZ)'
	-$(DSH) plugin --profile $(PROFILE) remove $(ADAPTER)
	$(DSH) plugin --profile $(PROFILE) add '$(ADAPTER_TGZ)'
	@printf 'installed; restart DSH then run /mcp-connector status\n'

link-local: build
	$(DSH) plugin --profile $(PROFILE) list
	-$(DSH) plugin --profile $(PROFILE) remove $(ADAPTER)
	$(DSH) plugin --profile $(PROFILE) add link:$(REPO)/packages/dsh-mcp-client

remove-local:
	$(DSH) plugin --profile $(PROFILE) remove $(ADAPTER)

clean:
	rm -rf dist
	@echo 'removed dist/'
