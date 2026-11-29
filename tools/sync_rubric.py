#!/usr/bin/env python3
"""
评分规则列表同步：重生成三份派生产物，并报告哪些角色的规则变了。

为什么要有这一步
----------------
vendor/miao 里每个角色的 artis.js 是评分规则的源头，下面三份是它的派生产物：
  src/gateway/miao/rubrics.json         驱动 GET /rubrics 规则列表接口（进仓库）
  docs/原神圣遗物评分规则总表.csv         人工查阅（进仓库）
  docs/原神圣遗物评分规则总表.html        人工查阅（进仓库）
上游一改规则（比如奥黛塔的命座门槛从 2 变 4），派生产物就得跟着重生成，
否则接口返回的还是旧规则。sync_miao 只搬 vendor/miao，不碰这些，这一步补上。

怎么报告变化
------------
只说「文件变了」没用 —— rubrics.json 几百行，看不出改了什么。
所以生成前后各读一次，按 avatarId + 规则名逐字段比，把条件 / 权重 / 依赖的变化
按人话打印出来。报告只影响终端输出，不落盘。

运行：python tools/sync_rubric.py（一般由 sync.py 编排调用）
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GEN = ROOT / "tools" / "gen_artis_table.ts"
RUBRICS = ROOT / "src" / "gateway" / "miao" / "rubrics.json"


def read_rubrics() -> dict | None:
    """读 rubrics.json；坏掉就当没有旧版本，别让它挡住重生成。"""
    if not RUBRICS.exists():
        return None
    try:
        return json.loads(RUBRICS.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return None


def role_of(rule: dict) -> str:
    """从 label「奥黛塔-高命」里取角色名，只用于打印。"""
    return (rule.get("label") or "").split("-")[0] or "?"


def describe(before: dict | None, after: dict) -> list[str]:
    """逐角色逐规则对比，返回人话描述；没变化返回空列表。"""
    if before is None:
        return ["  首次生成，没有旧版本可比"]

    keys = after.get("keys", [])
    old = before.get("rubrics", {})
    new = after.get("rubrics", {})
    lines: list[str] = []

    ids = sorted(set(old) | set(new), key=lambda x: int(x) if str(x).isdigit() else 0)
    for aid in ids:
        o_list, n_list = old.get(aid, []), new.get(aid, [])
        if not o_list:
            lines.append(f"  {aid}：新增角色，{len(n_list)} 条规则")
            continue
        if not n_list:
            lines.append(f"  {aid}：删掉了这个角色")
            continue

        role = role_of(n_list[0]) or role_of(o_list[0])
        o_by = {r.get("name"): r for r in o_list}
        n_by = {r.get("name"): r for r in n_list}
        for name in sorted(set(o_by) | set(n_by)):
            o, n = o_by.get(name), n_by.get(name)
            head = f"  {role}（{aid}）· {name}："
            if n is None:
                lines.append(head + "规则被删")
                continue
            if o is None:
                lines.append(head + f"新增规则（{n.get('cond') or '无条件'}）")
                continue

            bits = []
            if o.get("cond") != n.get("cond"):
                bits.append(f"条件「{o.get('cond')}」→「{n.get('cond')}」")
            if o.get("deps") != n.get("deps"):
                bits.append(f"依赖「{o.get('deps')}」→「{n.get('deps')}」")
            if o.get("isBase") != n.get("isBase"):
                bits.append(f"兜底 {o.get('isBase')}→{n.get('isBase')}")
            ow, nw = o.get("weights", []), n.get("weights", [])
            if ow != nw:
                for i, (x, y) in enumerate(zip(ow, nw)):
                    if x != y:
                        attr = keys[i] if i < len(keys) else f"#{i}"
                        bits.append(f"{attr} {x}→{y}")
            if bits:
                lines.append(head + "；".join(bits))
    return lines


def main() -> int:
    before = read_rubrics()

    print("重生成评分规则列表（gen_artis_table.ts 从 vendor/miao 实测）", flush=True)
    r = subprocess.run(
        ["node", "--disable-warning=ExperimentalWarning", str(GEN)],
        cwd=ROOT, text=True, encoding="utf-8", errors="replace",
        capture_output=True,
    )
    if r.returncode != 0:
        print(f"生成器失败（rc={r.returncode}）：", file=sys.stderr)
        print(r.stdout, file=sys.stderr)
        print(r.stderr, file=sys.stderr)
        return r.returncode

    # 生成器的校验报告照原样转发：里面可能藏着「静态线和动态线配不上」的警告，
    # 那说明某条规则没还原对，不能闷声吞掉。
    if r.stdout.strip():
        print(r.stdout.rstrip())

    after = read_rubrics()
    if after is None:
        print("生成器没写出可解析的 rubrics.json", file=sys.stderr)
        return 1

    changes = describe(before, after)
    if changes:
        print(f"\n规则列表变化（{len(changes)} 处）：")
        for line in changes:
            print(line)
    else:
        print("\n规则列表与上一版一致")

    return 0


if __name__ == "__main__":
    sys.exit(main())
