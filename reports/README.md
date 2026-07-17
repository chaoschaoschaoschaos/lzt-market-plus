# Benchmark reports

Файлы `benchmark.json` и `BENCHMARK.md` создаются командой:

```bash
node scripts/benchmark-pricing.mjs --input data/benchmark/holdout.jsonl
```

В репозиторий рекомендуется публиковать только агрегированный Markdown-отчёт по реальному holdout-набору. Сырые строки продаж могут содержать публичные данные карточек и не должны автоматически коммититься.
