import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(
  new URL("../apps/extension/src/content/modules/price-intel.js", import.meta.url),
  "utf8"
);

test("price panel explains market evidence and the final price breakdown", () => {
  assert.match(source, /LZT\+ оценка цены · v1\.5\.1/);
  assert.match(source, /Разница с оценкой/);
  assert.match(source, /Данные рынка/);
  assert.match(source, /Из чего сложилась оценка/);
  assert.match(source, /Рыночная база/);
  assert.match(source, /Что важно проверить/);
  assert.match(source, /Недостаточно данных для надёжной оценки/);
  assert.match(source, /Числовой ориентир скрыт/);
  assert.match(source, /Ограничения оценки/);
  assert.match(source, /Полная магазинная стоимость не равна цене аккаунта/);
  assert.match(source, /Примерная стоимость такого пополнения/);
  assert.match(source, /Заявленная стоимость инвентаря: \$\{inventoryText\}/);
  assert.match(source, /virtual_currency_replacement_usd/);
  assert.match(source, /Тип доступа указан как GA/);

  const panelBlock = source.slice(
    source.indexOf("function createPricePanel"),
    source.indexOf("function nodeText")
  );
  assert.doesNotMatch(panelBlock, /\["Сегмент"/);
  assert.doesNotMatch(panelBlock, /\["Выборка"/);
  assert.doesNotMatch(panelBlock, /\["Рынок сравнения"/);
  assert.doesNotMatch(panelBlock, /бакет \$\{/);
  assert.doesNotMatch(panelBlock, /процентил/);
  assert.doesNotMatch(panelBlock, /Steam-библиотекам/);

  assert.doesNotMatch(source, /Оценка учитывает характеристики именно категории/);
  assert.doesNotMatch(source, /сравниваются только с другими/);
  assert.doesNotMatch(source, /сравниваются только внутри/);
  assert.doesNotMatch(source, /Оценка основана на лотах того же сервиса/);
});
