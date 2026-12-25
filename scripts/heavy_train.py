#!/usr/bin/env python3
"""server/heavy.json: thick / thin Allah, learned from qaris reading right (then the word itself says which it is).
    python heavy_train.py CLIPS.json server/heavy.json
CLIPS: [{"audio": file, "npz": file with ph and at (the sounds model over it), "qari": name, "thick": [1, 0, …] each Allah in order}]"""
import json, os, subprocess, sys
import numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'server'))
import heavy
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import LeaveOneGroupOut


def load(f):
    return np.frombuffer(subprocess.run(['ffmpeg', '-v', 'quiet', '-i', f, '-ac', '1', '-ar', '16000', '-f', 'f32le', '-'], capture_output=True).stdout, dtype=np.float32)


X, y, g = [], [], []
for c in json.load(open(sys.argv[1])):
    z = np.load(c['npz'], allow_pickle=True); p = heavy.places(load(c['audio']), str(z['ph']), z['at'])
    if len({*c['thick']}) != 1:
        continue
    for _, x in p:
        X.append(x); y.append(c['thick'][0]); g.append(c['qari'])
X, y, g = np.array(X), np.array(y), np.array(g)
fit = lambda A, b: LogisticRegression(C=0.05, class_weight='balanced', max_iter=3000).fit(A, b)
p = np.zeros(len(y))
for a, b in LeaveOneGroupOut().split(X, y, g):
    p[b] = fit(X[a], y[a]).predict_proba(X[b])[:, 1]
print(f'{len(y)} places, {len(set(g))} qaris, each judged by a model that never heard them: thick right {np.mean(p[y == 1] > .5):.3f} ({sum(y)}), thin right {np.mean(p[y == 0] < .5):.3f} ({sum(y == 0)}); '
      f'surest wrong ones: thick {p[y == 1].min():.2f}, thin {p[y == 0].max():.2f}')
m = fit(X, y)
json.dump({'w': [round(float(v), 5) for v in m.coef_[0]], 'b': round(float(m.intercept_[0]), 5), 'qaris': len(set(g)), 'places': len(y)}, open(sys.argv[2], 'w'))
