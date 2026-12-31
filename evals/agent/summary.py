"""Prints the results of runs.jsonl. Usage: python3 summary.py [file] [-v]"""
import collections, json, os, statistics as st, sys
args = [a for a in sys.argv[1:] if a != "-v"]
rows = [json.loads(l) for l in open(args[0] if args else os.path.join(os.path.dirname(os.path.abspath(__file__)), "results/runs.jsonl"))]
valid = [r for r in rows if not r["outage"]]
kind = lambda r: "look" if r["id"].startswith("look-") else "healthy" if r["achievable"] else "broken"
print(f"runs {len(rows)}, not counted (AI provider down) {len(rows) - len(valid)}, tasks {len({r['id'] for r in valid})}, cost US${sum(r['cost'] for r in rows):.3f}")
for k in ("healthy", "look", "broken"):
    g = [r for r in valid if kind(r) == k]
    if not g: continue
    s = sorted(r["seconds"] for r in g)
    done, ok = sum(r["done"] for r in g), sum(r["approved"] for r in g)
    print(f"{k:8} n={len(g):3} data right={done} approved={ok} approved but wrong={sum(r['approved'] and not r['done'] for r in g)} done but not approved={sum(r['done'] and not r['approved'] for r in g)} | seconds median={st.median(s):.0f} max={s[-1]:.0f} | cost avg={sum(r['cost'] for r in g)/len(g):.4f}")
print("verdicts", dict(collections.Counter(f"{kind(r)}:{r['verdict']}" for r in valid)))
calls = collections.defaultdict(lambda: [0, 0, 0, 0.0])
for r in valid:
    for c in r["calls"]:
        x = calls[c["role"]]; x[0] += 1; x[1] += c.get("ms") is None; x[2] += c.get("ms") or 0; x[3] += (c.get("usage") or {}).get("cost") or 0
n = sorted(len(r["calls"]) for r in valid)
print(f"AI calls per run: median={st.median(n):.0f} avg={sum(n)/len(n):.1f} max={n[-1]}")
for role, (n, bad, ms, cost) in calls.items(): print(f"{role:11} calls={n} failed={bad} seconds={ms/1000:.0f} cost={cost:.3f}")
if "-v" in sys.argv:
    by = collections.defaultdict(list)
    for r in valid: by[r["id"]].append(r)
    for i, g in by.items(): print(f"{i:24}", " ".join(("data-ok" if r["done"] else "data-NO" if r["achievable"] else "broken ") + ("+approved" if r["approved"] else "-rejected") + f"({r['verdict']},{r['seconds']:.0f}s)" for r in g))
