# ADR-0009：源码准备与部署解耦、环境×版本策略矩阵与 `source-manifest.env` 锁定

- 状态：Accepted
- 日期：2026-12-30
- 相关文档：[`ARCHITECTURE.md`](../ARCHITECTURE.md)、[`OPERATIONS.md`](../OPERATIONS.md)、[`TEST_PLAN.md`](../TEST_PLAN.md)

## 背景

此前 `dep/local-user-deploy.sh` 同时负责校验、上传、分派与验收，源码版本和固定文件名直接写死在脚本中：操作机必须预先在 `../source/` 手工准备六个固定版本的包，脚本本身不区分 test/production，也无法表达“测试用本地最新代码 + 本地现有工具链基线”“生产从上游获取固定初始 tag”“联网获取最新稳定版”等不同发布诉求。若只在操作机校验本地 A 版本，而远端脚本按另一套硬编码版本构建，还存在版本漂移风险；用户也不容易确认本次部署实际使用的业务 commit、上游 tag 与每个包的校验值。

约束：仓库保持零运行时 npm 依赖与纯静态/Node 内置模块形态；部署脚本面向 Bash/常见 GNU 工具；不得写入真实主机、凭据或私钥；文档、脚本与测试不能把易过期的最新版本号硬编码成门禁；`source-manifest.env` 不能通过直接 `source` 执行（避免任意命令执行）。

## 决策

1. **拆分源码准备入口**：新增 `dep/local-user-source.sh`，负责按环境与版本策略准备六个包并生成 `source-manifest.env`；`dep/local-user-deploy.sh` 负责读取并校验清单、上传、分派与验收。公共默认基线与清单解析放进 `dep/lib/source.sh`，供操作机与目标机脚本共用。部署前必须先运行 `local-user-source.sh`，再运行 `local-user-deploy.sh`。
2. **环境 × 版本策略二维矩阵**：

   | 环境 | `initial` | `latest-stable` |
   | --- | --- | --- |
   | `test` | 业务代码现场打包本地最新工作区；五个工具链包读取同级 `source/` 现有基线（只更新 app tar 与 manifest，不覆盖现有基线包） | 业务代码仍现场打包本地最新工作区；工具链联网解析并获取最新稳定版；最新包写入输出目录且不删除旧基线文件 |
   | `production` | 业务代码从 GitHub git 获取固定初始 tag `v1.1.0`；工具链从 GitHub git 获取固定基线版本，Node 使用官方预编译 tar | 业务代码获取最新正式 semver `vX.Y.Z` tag；工具链联网解析并获取最新稳定版，Node 使用官方最新 LTS 预编译 tar |

3. **初始固定版本基线**（集中在 `dep/lib/source.sh`）：Nginx `1.30.9`、OpenSSL `4.1.1`、PCRE2 `10.50`、zlib `1.4`、Node `26.15.1`、业务 `v1.1.0`。初始基线是固定快照；`latest-stable` 每次运行实时解析，不在脚本/文档/测试中写死易过期的“最新版本号”作为门禁，避免随时间失效。
4. **上游来源与 latest-stable 解析规则**：
   - 业务代码：`https://github.com/shapelessdoor/tractor-poker.git`，取最高正式 `vX.Y.Z` tag。
   - Nginx：`https://github.com/nginx/nginx.git`，按官网下载页 `https://nginx.org/en/download.html` 标注的 `Stable version` 取 `release-<ver>` tag。
   - OpenSSL：`https://github.com/openssl/openssl.git`，取最高正式非预发布 `openssl-<ver>` tag；PCRE2：`https://github.com/PCRE2Project/pcre2.git`，取最高正式非 RC `pcre2-<ver>` tag（必要时递归初始化子模块并确认目录非空）；zlib：`https://github.com/madler/zlib.git`，取最高正式 `v<ver>` tag。
   - Node：从 `https://nodejs.org/dist/index.json` 取最新 `lts != false` 的版本，下载 `https://nodejs.org/dist/v<ver>/node-v<ver>-linux-x64.tar.xz` 并用同目录 `SHASUMS256.txt` 校验。
5. **默认输出目录隔离**：test 默认写回 `../source/`（可用 `--source-dir`/`--out-dir` 覆盖），production 默认写独立目录 `../source-production/`（可用 `--out-dir` 覆盖），避免生产源码准备污染测试基线包。输出目录中保留同一批旧包，直到对应版本被新产物替换；`latest-stable` 不清空既有基线文件。
6. **统一清单与安全解析**：`source-manifest.env` 以白名单 `KEY='value'` 格式记录环境、版本策略、生成时间、业务来源/ref/commit、五个工具链版本、六个包名与各自 SHA-256。`dep/lib/source.sh` 只用 `grep`/`sed` 读取白名单字段并校验枚举、版本格式、文件名 basename 与 64 位小写十六进制哈希，**禁止直接 `source` 清单**。
7. **版本锁定传递到目标机**：`local-user-deploy.sh` 强制要求清单存在、清单 `SOURCE_ENV` 与 `--env` 一致，按清单中的文件名与哈希校验六个包，再把清单与包上传并复核远端哈希；目标机脚本从上传后的清单读取同一组版本进行编译/部署，保证本地验证与远端构建使用同一选择。远端直接手工调用时，若清单不存在仍保留默认基线兼容行为。
8. **离线可测**：`local-user-source.sh` 支持通过 `TP_SOURCE_*` 环境变量覆盖上游 git/下载页/Node dist/index 地址、初始业务 ref、GitHub API 地址与镜像列表，测试用本地 git 仓库与 `file://` fixture 离线覆盖四种组合、Node 校验失败、缺 tag/缺基线包、参数校验、tar 排除项、manifest 合法性与镜像候选生成（官方优先、多镜像顺序、空字符串关闭、非 GitHub URL 不追加）。
9. **GitHub 镜像兜底与单次失败即切换**：GitHub tags 读取优先官方 API（支持 `TP_SOURCE_GITHUB_TOKEN`/`GITHUB_TOKEN`），失败后按镜像顺序 `git ls-remote` 再回退官方 git；源码 clone 按“官方 → 各镜像”逐个探测与单次尝试，探测不通或失败立即切下一个，官方 `github.com` 探测失败后缓存跳过（镜像仍逐个尝试）；PCRE2 子模块通过 `url.<镜像前缀>https://github.com/.insteadOf` 复用并切换镜像。镜像规则为 `<镜像前缀>/<原始 GitHub URL>`，默认内置 `https://gh-proxy.com`、`https://ghproxy.net`，`TP_SOURCE_GITHUB_MIRRORS` 可覆盖或置空关闭；非 GitHub URL 不追加镜像。第三方镜像可用性不作保证。

## 影响

### 正面

- 源码准备与部署职责清晰；操作机可预先准备并审计版本，部署脚本只消费受校验的清单。
- 环境与版本策略可复现：test 不污染基线，production 使用独立目录与 GitHub 固定/最新稳定来源。
- 目标机与操作机使用同一 manifest 版本与哈希，避免“本地校验 A、远端构建 B”。
- 清单传递包含业务 commit 与所有包摘要，便于发布留痕与排障；安全检查阻止直接 `source` 带来的注入风险。
- 离线 fixture 测试不依赖真实网络，CI 可稳定运行；latest-stable 不把易过期版本号作为门禁。

### 代价与约束

- 多了一步显式源码准备命令；忘记先生成 `source-manifest.env` 会被 `local-user-deploy.sh` 拒绝。
- `production + initial` 依赖仓库存在 `v1.1.0` tag；若缺失需先在发布仓库创建 tag，否则脚本会明确失败。
- 联网获取 latest-stable 受 GitHub/官网/Node 下载站可用性与 tag 命名规则影响；默认国内镜像属于第三方服务，长期可用性不受本仓库控制，需通过 `TP_SOURCE_GITHUB_MIRRORS` 覆盖或置空关闭；上游规则变化或下载失败时需更新解析逻辑与 fixture。
- 仅切换部署环境而不重新准备对应环境源码会被环境一致性校验拒绝（test 与 production 清单不可混用）。
- 远端直接手工传包调用时没有清单则回退默认基线，不能享受 manifest 版本锁定；常规路径应使用 `local-user-source.sh` → `local-user-deploy.sh`。

## 关联

- 代码：`dep/lib/source.sh`、`dep/local-user-source.sh`、`dep/local-user-deploy.sh`、`dep/ecs-root-setup.sh`、`dep/ecs-only-user-deploy.sh`、`dep/ecs-user-deploy.sh`。
- 测试：`test/deploy/local-source.test.sh`、`test/deploy/local-dryrun.test.sh`、`test/deploy/run.sh`。
- 文档：`doc/OPERATIONS.md` 第 14 章、`doc/ARCHITECTURE.md` 第 8 章、`doc/TEST_PLAN.md`。
