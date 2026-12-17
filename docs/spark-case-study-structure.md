# Spark 数据转换框架 · 案例页结构（本次任务核心）

> 目标：把「企业级 Spark 数据转换框架」能力在个人主页上变成可验证的证据，而不是关键词堆叠。
> 页面地址：`/spark/`（主页只保留入口，不把案例内容堆在首页）。

## 0. 核心原则

- 首页是目录，不是长文：只放一句话定位、两个入口、简短关于与联系方式。
- 案例页只讲一个项目：配置驱动、可扩展、可测试的 Spark 批量数据转换框架。
- 每一块内容都要回答面试官的一个疑问：你懂不懂 Spark 批量转换、会不会设计框架、能不能优化性能、能不能工程化交付。
- 不编造银行生产经历和性能数字。基准数据和场景明确标注为合成银行数据；性能数字只在真实跑完后填写。
- 保持浅色、克制的编辑风格，不用大屏、霓虹、复杂动效。

## 1. 首屏 Hero

- 一句定位：`配置驱动的 Spark 批量数据转换框架`
- 一段副标题：面向银行批量 ETL，把清洗、过滤、关联、聚合、数据质量校验从硬编码任务中抽离成可复用组件。
- 关键标签：`PySpark` · `Spark SQL` · `DataFrame API` · `FastAPI` · `Data Quality`
- 动作按钮：看架构 / 看配置示例 / 返回 AI Demo
- 状态标签：`案例页 v0.1 · 最小版本`

## 2. 背景与目标

- 银行批量数据平台的典型痛点：
  - 转换逻辑散落在脚本和 SQL 里，复制粘贴多、复用少；
  - 清洗、校验、写入、重试逻辑每个任务各写一遍；
  - 口径和数据结构变化时，改动面大、回归成本高；
  - 运行过程缺少数据质量指标和可观测性。
- 框架目标：新增一条批量转换链路 = 一份配置 + 复用/注册 Transformer，而不是复制一个新任务。

## 3. 架构设计

展示并解释这几层：

`任务配置 / 元数据 → Schema 校验与参数注入 → Pipeline DAG 解析 → Transformer 插件执行（Spark） → 数据质量与运行指标 → REST API / CLI`

### 核心抽象

| 抽象 | 职责 |
| --- | --- |
| `PipelineSpec` / `StepSpec` | 把 YAML/JSON 配置解析成强类型对象，提交 Spark 前完成校验 |
| `Transformer` SPI | 统一 `validate` / `transform(df, ctx)` 接口，内置组件 + 可注册自定义插件 |
| `DAG` / `ExecutionContext` | 解析步骤依赖、管理中间结果、写入策略与幂等性 |
| `Data Quality` | not-null / unique / range / referential 等规则，隔离错误数据并产出指标 |
| `REST API` | FastAPI 提供校验、提交运行、查询状态等接口，方便与企业平台集成 |

## 4. 配置示例与代码片段

放一份 15–25 行的配置示例和一个精简执行入口，覆盖：

- `source` / `sink`
- `filter` / `join` / `aggregate` 等内置 Transformer
- `quality` 规则
- `broadcast`、分区写入等可配置项

不贴整个仓库；目标是让面试官 30 秒内看懂「配置如何驱动 Spark 执行」。

## 5. 性能优化：实验设计与实测

在合成银行交易数据上做对照实验（例如 `dwd_txn` 中约 30% 交易集中在热点商户 `M0001` 的倾斜场景）：

| 方案 | 优化点 | 观察指标 |
| --- | --- | --- |
| Baseline | 默认 sort-merge join、默认分区 | 总耗时、shuffle read、spill |
| Broadcast | 小维表广播 / 合理 broadcast 阈值 | 总耗时、shuffle 量变化 |
| AQE + Skew Join | 开启 AQE、倾斜 Join 处理 | stage 耗时、倾斜任务耗时 |
| Salting | 热点 key 加盐打散后再聚合 | 数据分布、总耗时 |

最终上线版必须填写真实实测数字和 Spark UI 截图；最小版本先保留实验设计和待回填位置。

## 6. 工程化与交付

- `pytest` + 本地 PySpark 单元测试（Transformer 输入输出断言）
- GitHub Actions CI、依赖锁定
- Docker Compose 本地运行环境
- 配置校验、结构化日志、运行指标
- RESTful API 与 OpenAPI 文档
- 安全边界：不执行用户提交的任意 Python/SQL 代码，避免变成远程代码执行入口

## 7. 当前进度与限制

- 已明确架构、配置协议、接口与性能实验方案
- 下一步：完成最小可运行 pipeline、真实 benchmark、GitHub 仓库与演示视频后再回填
- 明确写出「批量处理」定位，不把重点放在流式能力上

## 8. 首页与多页面结构

本次最小版本采用多 URL 路径：

| 路径 | 页面 | 职责 |
| --- | --- | --- |
| `/` | `frontend/index.html` | 精简首页：定位 + 两个项目入口 + 关于/联系 |
| `/spark/` | `frontend/spark/index.html` | Spark 数据转换框架案例页 |
| `/demo/` | `frontend/demo/index.html` | 原 AI 对话 Demo 独立成页 |
| `/auth.html` | `frontend/auth.html` | 登录 / 注册 / 邮箱验证 |

导航在三个主页面之间保持一致，首页不再内嵌 Demo 和所有细节。