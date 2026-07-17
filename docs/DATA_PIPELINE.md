# Data pipeline

Pipeline инкрементальный: полный scan нужен для bootstrap и периодической сверки, а не
перед каждой оценкой.

## Этапы

1. **Light collection** — item id, category, origin, price, title, seller context, raw payload.
2. **Normalization** — stable category/origin, numeric fields, dates, risk flags.
3. **Category features** — Steam library range, inventory, ranks, activity and other signals.
4. **Snapshots** — first/last seen, price history, disappearance signal.
5. **Robust statistics** — median, Q10/Q25/Q75/Q90 and MAD per comparable bucket.
6. **Evaluation** — adjusted ranges, confidence, verdict and explanations.
7. **Export** — compact, credential-free extension snapshot.

## Refresh strategy

```text
new lots       -> часто
expensive lots -> чаще дешёвых старых
opened by user -> enrich on demand
full light scan -> периодическая reconciliation
```

## Segmentation

```text
category -> normalized origin -> content bucket -> optional age/game/rank buckets
```

Если узкая выборка ненадёжна, используется hierarchical backoff до более широкого
бакета. Steam library retail value не смешивается с inventory value и не считается
confirmed resale value.

## Data safety

В features запрещено сохранять passwords, cookies, mafiles, TOTP secrets, raw email,
phone, buyer data и другие credentials. Raw payload должен быть защищён как приватный
операционный dataset и не включаться в Git.
