---
name: dianwo-english-mcp
description: 使用 Dianwo 英语 MCP（远程 HTTP 或桌面端 stdio）创建详细、准确的单词、短语和句子学习内容。包含鉴权、工具调用流程、数据质量规范与完整示例。
---

# Dianwo 英语 MCP Skill

本 Skill 说明如何通过 Dianwo 英语的 MCP 服务，为当前用户创建**详细、准确、适合英语学习**的单词、短语和句子数据。支持远程 HTTP MCP 与桌面端本地 stdio MCP 两种方式。

## 1. 服务地址与鉴权

### 远程 MCP 地址

- 生产环境：`https://api.dianwo.cc/v1/mcp`
- 本地开发：`http://localhost:9898/mcp` 或 `http://localhost:9898/api/v1/mcp`

当前为无状态 Streamable HTTP MCP 服务，只支持 `POST` 请求。

### 获取凭证

在桌面端「设置 → 账号 → Access Token」中点击新建/重新生成，获取：

- `userId`：用户 ID
- `accessToken`：以 `dwa_` 开头的 Access Token

重新生成后旧 Access Token 会立即失效。

### 传递凭证

普通用户凭证推荐通过请求头传递：

```json
{
  "mcpServers": {
    "dianwo": {
      "type": "http",
      "url": "https://api.dianwo.cc/v1/mcp",
      "headers": {
        "x-user-id": "<你的 userId>",
        "x-access-token": "<你的 accessToken>"
      }
    }
  }
}
```

也支持：

- `x-user-id: <userId>` + `Authorization: Bearer <accessToken>`
- 查询参数：`?userId=<userId>&accessToken=<accessToken>`

### 公共内容超级令牌

服务端配置 `SUPER_TOKEN` 后，可以直接使用超级令牌调用 MCP，创建公共集合和公共内容，无需提供 `userId` 和 `accessToken`：

- `Authorization: Bearer <SUPER_TOKEN>`
- 或 `x-api-key: <SUPER_TOKEN>`

> 不要把 `accessToken` 或 `SUPER_TOKEN` 写入公开代码仓库或分享给他人。

### 桌面端本地 MCP（stdio）

桌面端应用内置基于 stdio 的 MCP 服务，不需要启动本地 HTTP 服务器，也不需要账号或 Access Token，直接读写本机 SQLite 数据库。在桌面应用「设置 → 模型 → 本地 MCP」中可以直接复制当前平台对应的配置。

macOS 示例（路径以应用实际安装位置为准）：

```json
{
  "mcpServers": {
    "dianwo": {
      "command": "/Applications/Dianwo.app/Contents/MacOS/Dianwo",
      "args": ["mcp"]
    }
  }
}
```

Windows 示例：

```json
{
  "mcpServers": {
    "dianwo": {
      "command": "C:\\Users\\<用户名>\\AppData\\Local\\Dianwo\\Dianwo.exe",
      "args": ["mcp"]
    }
  }
}
```

两种方式的选择：

- 操作云端账号数据、公共集合，或使用 `SUPER_TOKEN`：使用远程 HTTP MCP。
- 离线操作本机数据：使用桌面端 stdio MCP。

> 桌面端 MCP 只读写本地数据库。用户登录后应用切换到云端数据时，本地 MCP 导入的内容仍保存在本地，不会自动出现在云端。

## 2. 可用工具

| 工具                | 作用                                                                                     |
| ------------------- | ---------------------------------------------------------------------------------------- |
| `list_collections`  | 列出内容集合；普通凭证返回当前账号可访问的集合，`SUPER_TOKEN` 返回公共集合               |
| `list_public_collections` | 查询公共集合，支持按名称搜索和限制返回数量                                         |
| `list_public_contents` | 查询指定公共集合中的内容，传入 `collection_id`                                       |
| `list_contents`     | 查询内容；普通凭证查询当前账号内容，`SUPER_TOKEN` 查询公共内容                           |
| `create_collection` | 创建公共集合（仅 `SUPER_TOKEN` 可用）                                                    |
| `create_word`       | 创建单词：按词性拆分释义，每个词性下挂短语，每个短语下挂例句；`SUPER_TOKEN` 创建公共单词 |
| `create_phrase`     | 创建短语，支持释义和例句；`SUPER_TOKEN` 创建公共短语                                     |
| `create_sentence`   | 创建句子，支持翻译、分块 `chunks` 与练习单元 `units`；`SUPER_TOKEN` 创建公共句子         |

普通用户使用 MCP 时若没有合集，可在应用中创建合集，再通过 `list_collections` 获取集合 ID 或名称；使用 `SUPER_TOKEN` 时可直接调用 `create_collection` 创建公共合集。

桌面端 stdio MCP 使用同一套工具与参数：不需要鉴权，直接读写本地集合和内容；本地模式没有公共集合概念，`list_public_collections` 与 `list_public_contents` 会直接读取本地集合和内容，`create_collection` 创建的是本地集合。

## 3. 标准工作流程

创建任何内容前，按顺序执行：

1. 调用 `list_collections`，确认目标合集是否存在，获取 `id` 与 `name`。
2. 调用 `list_contents`，按 `kind` / `query` / `collection_id` 检查是否已存在相同内容，避免重复创建。
3. 根据内容粒度选择工具：
   - 公共集合 → `create_collection`（需要 `SUPER_TOKEN`）
   - 单个单词 → `create_word`
   - 固定搭配、习语、动词短语 → `create_phrase`
   - 完整句子 → `create_sentence`
4. 一次性提交完整、结构化的字段，不要只传 `text` 和 `translation`；MCP 工具只校验和保存数据，不调用大模型生成内容。
5. 检查返回结果，核对字段是否完整、翻译是否准确；必要时用 `list_contents` 再次确认归属合集。

### 合集参数

- 优先使用 `collection_ids`（从 `list_collections` 获取的 `id`）。
- 普通用户使用 `collection_names` 时，必须是当前用户拥有（`role=owner`）的合集名称。
- `SUPER_TOKEN` 创建公共内容时只能关联公共集合，`collection_ids` 和 `collection_names` 都按公共集合解析。
- 除非用户明确要求不归类，否则创建内容时都应指定合集。

## 4. 数据质量要求（重要）

不要把「只插入单词 + 一句解释」当作完成。生成的每条内容都应尽量达到以下标准：

### 通用规则

- **翻译准确**：使用自然、准确的中文；单词按词性拆分，每个词性的释义写在对应 `senses[].translation` 中；短语/习语翻出实际含义，不要逐词直译。
- **内容真实**：只填写有把握的事实，不要编造罕见含义、错误音标或不存在的搭配。
- **例句自然**：使用地道、语法正确的英文例句，并配准确中文翻译；每条例句尽量体现不同语境或用法。
- **不要只给最少字段**：单词必须按词性拆成 `senses`，每个词性对应一个 `translation`，该词性下挂 `phrases`，每个短语下挂 `examples` 例句。
- **避免重复**：创建前先查询已有内容；同一合集内不要重复添加相同文本。
- **先核对再创建**：当前 MCP 工具以创建为主，创建前应自行校验字段、字符范围与分块索引。

### `create_word` 字段要求

| 字段                                  | 要求                                                                                                                                                           |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `text`                                | 英文单词，最长 100 字符                                                                                                                                        |
| `phonetic`                            | 标准 IPA 音标，必须使用斜杠包裹，例如 `/ˈpeɪ.ʃənt/`                                                                                                            |
| `senses`                              | 必填，按词性拆分的释义数组，至少 1 项。每项结构：`{ "upos": "noun", "translation": "该词性的中文释义", "phrases": [ ... ] }`                                   |
| `senses[].upos`                       | 单个词性，例如 `noun`、`verb`、`adjective`、`adverb`                                                                                                           |
| `senses[].translation`                | 该词性单独对应的准确中文释义，不要把多个词性混在一个 translation 中                                                                                            |
| `senses[].phrases`                    | 该词性对应的短语列表。每个短语结构：`{ "phrase": "短语", "translation": "短语中文翻译", "examples": [{ "sentence": "英文例句", "translation": "例句中文" }] }` |
| `language`                            | 默认 `en`                                                                                                                                                      |
| `inflections`                         | 完整常用词形变化，每项包含 `label`（如 复数、第三人称单数、过去式、过去分词、现在分词、比较级、最高级）和 `form`；不可数或无明显变化时可为空数组               |
| `collection_ids` / `collection_names` | 指定归属合集                                                                                                                                                   |

### `create_phrase` 字段要求

| 字段                                  | 要求                                                                              |
| ------------------------------------- | --------------------------------------------------------------------------------- |
| `text`                                | 英文短语/习语/动词短语，最长 100 字符                                             |
| `translation`                         | 实际含义，必要时补充语域或使用场景                                                |
| `examples`                            | 建议 2～4 条例句，覆盖不同语境，每项包含 `sentence` 和 `translation`              |
| `collection_ids` / `collection_names` | 指定归属合集                                                                      |

### `create_sentence` 字段要求

| 字段                                  | 要求                                                                                                                      |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `text`                                | 英文句子，最长 500 字符                                                                                                   |
| `translation`                         | 自然、完整的整句中文翻译                                                                                                  |
| `chunks`                              | 有意义的分块数组；推荐传对象数组，每项包含 `index`、`text`、`translation`、`role`、`role_label`、`start_char`、`end_char` |
| `units`                               | 练习单元数组；每项包含 `index`、`text`、`kind`（`chunk` / `cumulative` / `full`）、`sentence_index`、`chunk_indexes`      |
| `collection_ids` / `collection_names` | 指定归属合集                                                                                                              |

句子分块注意事项：

- 分块文本按原句顺序拼接后应与原句一致，不要遗漏标点或单词。
- `start_char` 和 `end_char` 使用原句中的字符索引（左闭右开），不确定时可不传。
- `role` 建议使用稳定英文标识，如 `subject`、`predicate`、`object`、`adverbial`、`clause`、`other`；`role_label` 使用中文，如 主语、谓语、宾语、状语、从句、其他。
- `units` 中 `chunk_indexes` 必须是有效分块索引；通常包含每个分块的 `chunk` 单元、逐步累积的 `cumulative` 单元，以及完整句子的 `full` 单元。分块和练习单元需由调用方 Agent 生成后提交。

## 5. 完整调用示例

### 示例一：创建详细单词

```json
{
  "name": "create_word",
  "arguments": {
    "text": "patient",
    "phonetic": "/ˈpeɪ.ʃənt/",
    "language": "en",
    "senses": [
      {
        "upos": "noun",
        "translation": "病人；患者",
        "phrases": [
          {
            "phrase": "cancer patient",
            "translation": "癌症患者",
            "examples": [
              {
                "sentence": "The doctor spoke privately with each cancer patient.",
                "translation": "医生与每位癌症患者单独交谈。"
              },
              {
                "sentence": "Every patient in the ward received a written care plan.",
                "translation": "病房里的每位患者都收到了一份书面护理计划。"
              }
            ]
          },
          {
            "phrase": "hospital patient",
            "translation": "住院病人",
            "examples": [
              {
                "sentence": "The hospital patient was discharged after a week of treatment.",
                "translation": "这名住院病人在接受一周治疗后出院了。"
              }
            ]
          }
        ]
      },
      {
        "upos": "adjective",
        "translation": "有耐心的；能容忍的",
        "phrases": [
          {
            "phrase": "be patient with",
            "translation": "对……有耐心",
            "examples": [
              {
                "sentence": "You need to be patient with young children.",
                "translation": "你需要对小孩子有耐心。"
              },
              {
                "sentence": "The teacher was patient with students who needed extra help.",
                "translation": "老师对那些需要额外帮助的学生很有耐心。"
              }
            ]
          },
          {
            "phrase": "stay patient",
            "translation": "保持耐心",
            "examples": [
              {
                "sentence": "She stayed patient even when the process took longer than expected.",
                "translation": "即使流程比预期更长，她仍然保持耐心。"
              }
            ]
          }
        ]
      }
    ],
    "inflections": [
      { "label": "复数", "form": "patients" },
      { "label": "比较级", "form": "more patient" },
      { "label": "最高级", "form": "most patient" }
    ],
    "collection_names": ["英语基础词汇"]
  }
}
```

### 示例二：创建详细短语

```json
{
  "name": "create_phrase",
  "arguments": {
    "text": "break the ice",
    "translation": "打破僵局；缓和气氛（常用于初次见面的社交场合）",
    "examples": [
      {
        "sentence": "He told a funny story to break the ice at the meeting.",
        "translation": "他讲了一个有趣的故事来缓和会议气氛。"
      },
      {
        "sentence": "A simple compliment can help break the ice with new colleagues.",
        "translation": "一句简单的赞美有助于和新同事打破僵局。"
      }
    ],
    "collection_names": ["英语基础词汇"]
  }
}
```

### 示例三：创建带分块和练习单元的句子

```json
{
  "name": "create_sentence",
  "arguments": {
    "text": "Although it was raining, we decided to take a walk in the park.",
    "translation": "尽管下着雨，我们还是决定去公园散步。",
    "chunks": [
      {
        "index": 0,
        "text": "Although it was raining,",
        "translation": "尽管下着雨，",
        "role": "clause",
        "role_label": "让步状语从句",
        "start_char": 0,
        "end_char": 24
      },
      {
        "index": 1,
        "text": "we decided",
        "translation": "我们决定",
        "role": "subject",
        "role_label": "主语和谓语",
        "start_char": 25,
        "end_char": 35
      },
      {
        "index": 2,
        "text": "to take a walk",
        "translation": "去散步",
        "role": "object",
        "role_label": "宾语",
        "start_char": 36,
        "end_char": 50
      },
      {
        "index": 3,
        "text": "in the park.",
        "translation": "在公园里。",
        "role": "adverbial",
        "role_label": "地点状语",
        "start_char": 51,
        "end_char": 63
      }
    ],
    "units": [
      {
        "index": 0,
        "text": "Although it was raining,",
        "kind": "chunk",
        "sentence_index": 0,
        "chunk_indexes": [0]
      },
      {
        "index": 1,
        "text": "we decided",
        "kind": "chunk",
        "sentence_index": 0,
        "chunk_indexes": [1]
      },
      {
        "index": 2,
        "text": "to take a walk",
        "kind": "chunk",
        "sentence_index": 0,
        "chunk_indexes": [2]
      },
      {
        "index": 3,
        "text": "in the park.",
        "kind": "chunk",
        "sentence_index": 0,
        "chunk_indexes": [3]
      },
      {
        "index": 4,
        "text": "Although it was raining, we decided",
        "kind": "cumulative",
        "sentence_index": 0,
        "chunk_indexes": [0, 1]
      },
      {
        "index": 5,
        "text": "Although it was raining, we decided to take a walk",
        "kind": "cumulative",
        "sentence_index": 0,
        "chunk_indexes": [0, 1, 2]
      },
      {
        "index": 6,
        "text": "Although it was raining, we decided to take a walk in the park.",
        "kind": "full",
        "sentence_index": 0,
        "chunk_indexes": [0, 1, 2, 3]
      }
    ],
    "collection_names": ["英语基础词汇"]
  }
}
```

## 6. 直接通过 MCP JSON-RPC 调用

### 调试桌面端 stdio MCP

```bash
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' \
  | "/Applications/Dianwo.app/Contents/MacOS/Dianwo" mcp
```

### 使用超级令牌创建公共集合

```bash
curl -s https://api.dianwo.cc/v1/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'Authorization: Bearer <SUPER_TOKEN>' \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/call",
    "params": {
      "name": "create_collection",
      "arguments": {
        "name": "公共英语词汇",
        "color": "#3d8bff"
      }
    }
  }'
```

使用 `SUPER_TOKEN` 调用 `create_word`、`create_phrase`、`create_sentence` 时，创建的内容为公共内容，归属集合也必须是公共集合。

### 列出工具

```bash
curl -s https://api.dianwo.cc/v1/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'x-user-id: <USER_ID>' \
  -H 'x-access-token: <ACCESS_TOKEN>' \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/list",
    "params": {}
  }'
```

### 调用创建工具

```bash
curl -s https://api.dianwo.cc/v1/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'x-user-id: <USER_ID>' \
  -H 'x-access-token: <ACCESS_TOKEN>' \
  -d '{
    "jsonrpc": "2.0",
    "id": 2,
    "method": "tools/call",
    "params": {
      "name": "create_word",
      "arguments": {
        "text": "patient",
        "phonetic": "/ˈpeɪ.ʃənt/",
        "senses": [
          {
            "upos": "noun",
            "translation": "病人；患者",
            "phrases": [
              {
                "phrase": "cancer patient",
                "translation": "癌症患者",
                "examples": [
                  {
                    "sentence": "The doctor spoke privately with each cancer patient.",
                    "translation": "医生与每位癌症患者单独交谈。"
                  }
                ]
              }
            ]
          },
          {
            "upos": "adjective",
            "translation": "有耐心的；能容忍的",
            "phrases": [
              {
                "phrase": "be patient with",
                "translation": "对……有耐心",
                "examples": [
                  {
                    "sentence": "You need to be patient with young children.",
                    "translation": "你需要对小孩子有耐心。"
                  }
                ]
              }
            ]
          }
        ],
        "collection_names": ["英语基础词汇"]
      }
    }
  }'
```

## 7. 返回格式与常见错误

成功时 MCP 返回 `content` 文本，内容为 JSON 字符串：

```json
{
  "ok": true,
  "content": {
    "id": "dct_xxx",
    "kind": "word",
    "text": "patient",
    "translation": "病人；有耐心的",
    "meta": {
      "phonetic": "/ˈpeɪ.ʃənt/",
      "senses": [
        {
          "upos": "noun",
          "translation": "病人；患者",
          "phrases": [
            {
              "phrase": "cancer patient",
              "translation": "癌症患者",
              "examples": [
                {
                  "sentence": "The doctor spoke privately with each cancer patient.",
                  "translation": "医生与每位癌症患者单独交谈。"
                }
              ]
            }
          ]
        },
        {
          "upos": "adjective",
          "translation": "有耐心的；能容忍的",
          "phrases": [
            {
              "phrase": "be patient with",
              "translation": "对……有耐心",
              "examples": [
                {
                  "sentence": "You need to be patient with young children.",
                  "translation": "你需要对小孩子有耐心。"
                }
              ]
            }
          ]
        }
      ],
      "inflections": [{ "label": "复数", "form": "patients" }]
    }
  }
}
```

失败时返回 `isError: true`，内容示例：

```json
{
  "ok": false,
  "error": {
    "code": "COLLECTION_NOT_FOUND",
    "message": "集合「xxx」不存在或你不是该集合的创建者。"
  }
}
```

常见错误：

- `INVALID_ARGUMENTS`：字段缺失或超出长度限制，按错误信息修正。
- `COLLECTION_NOT_FOUND`：合集不存在或不属于当前用户，先调用 `list_collections` 确认。
- `CONFLICT` / 重复内容相关错误：先调用 `list_contents` 检查已有数据。
- HTTP `401`：`userId` 或 `accessToken` 无效，请重新获取或生成 Access Token。

## 8. 创建前最终检查清单

- [ ] 已调用 `list_collections` 并选择正确合集
- [ ] 已调用 `list_contents` 检查重复
- [ ] 单词：包含音标、词形变化，并按词性拆分 `senses`；每个词性有独立 `translation`，每个词性下有短语，每个短语有例句
- [ ] 短语：包含准确实际含义和多个语境例句
- [ ] 句子：包含自然整句翻译、准确分块翻译和练习单元
- [ ] 所有中文翻译自然准确，英文例句语法正确
- [ ] 已核对创建返回结果
