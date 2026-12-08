---
title: "思源体验：流程与数据图"
description: "可编辑的 Mermaid 流程图和 ECharts 数据图，全部使用演示数据。"
pubDate: 2026-12-08
category: "知识库体验"
tags: ["思源体验","图表"]
featured: false
draft: false
sySourceId: "20261208205823-4w2vpy8"
---

这是一篇可公开的图表体验笔记。流程图和数据图由代码块生成，下面也保留了一张静态图片便于对照。所有数量均为演示数据。

## Mermaid 流程图

```mermaid
flowchart LR
  A["收集碎片"] --> B["按主题整理"]
  B --> C["建立笔记引用"]
  C --> D["选定公开笔记"]
  D --> E["发布到 flower"]
```

## ECharts 数据图

```echarts
{
  "title": {
    "text": "每周学习记录数量",
    "subtext": "示例数据，不代表真实学习记录",
    "left": "center"
  },
  "tooltip": {
    "trigger": "axis"
  },
  "grid": {
    "left": 45,
    "right": 20,
    "top": 80,
    "bottom": 35
  },
  "xAxis": {
    "type": "category",
    "data": [
      "第1周",
      "第2周",
      "第3周",
      "第4周",
      "第5周",
      "第6周"
    ]
  },
  "yAxis": {
    "type": "value",
    "minInterval": 1
  },
  "series": [
    {
      "name": "记录数",
      "type": "bar",
      "data": [
        2,
        3,
        5,
        4,
        7,
        8
      ],
      "itemStyle": {
        "color": "#3e7a59",
        "borderRadius": [
          4,
          4,
          0,
          0
        ]
      }
    }
  ]
}
```

## 静态图表图片

![每周学习记录数量：示例数据](/images/siyuan/siyuan-diagram-demo/weekly-notes-demo-20261208205822-derr6jw-b1977781249f.png)

## 动手试一试

点击流程图或数据图对应的内容块，进入代码编辑；可以把流程节点的文字改掉，或者把数据图最后一个数字从 8 改成 9。退出编辑后看图表是否更新。

相关笔记：[图片与资料](/blog/siyuan-image-demo/)、[圆面积与平均值](/blog/siyuan-math-demo/)。

#思源体验#​ ​#图表#
