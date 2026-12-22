import test from 'node:test';
import assert from 'node:assert/strict';
import {renderTelegramText} from '../src/presentation.ts';

test('renders Markdown tables as labeled rows suited to a phone',()=>{
 const source='Önce\n\n| Ürün | Durum |\n| :--- | ---: |\n| Çığ | Hazır |\n| Işık | Bekliyor |\n\nSonra';
 assert.equal(renderTelegramText(source),'Önce\n\nÜrün: Çığ\nDurum: Hazır\n\nÜrün: Işık\nDurum: Bekliyor\n\nSonra');
});
test('preserves ordinary text, Unicode, newlines, and table requests without success labels',()=>{
 for(const source of ['Yalnızca tablo yap.','Türkçe: ıİşŞğĞüÜöÖçÇ\n\n  girintili\n','a | b\nc | d','| a | b |\n| --- | --- |']) {
  assert.equal(renderTelegramText(source),source);
 }
});
test('keeps fenced code tables verbatim including longer fences and tildes',()=>{
 for(const fence of ['```','````','~~~']) {
  const source=`Örnek\n${fence}markdown\n| A | B |\n| --- | --- |\n| x | y |\n${fence}\nBitti`;
  assert.equal(renderTelegramText(source),source);
 }
 assert.equal(renderTelegramText('```\n| A | B |\n| --- | --- |\n| x | y |'),'```\n| A | B |\n| --- | --- |\n| x | y |');
});
test('supports tables without outer pipes and retains escaped and inline-code pipes',()=>{
 assert.equal(renderTelegramText('Ad | Değer\n--- | ---\nTürkçe | `a|b` ve a\\|b'),'Ad: Türkçe\nDeğer: `a|b` ve a\\|b');
});
test('preserves CRLF and leaves malformed table rows untouched',()=>{
 assert.equal(renderTelegramText('A | B\r\n--- | ---\r\nx | y\r\n'),'A: x\r\nB: y\r\n');
 const malformed='| A | B |\n| --- | --- |\n| x | y | z |';
 assert.equal(renderTelegramText(malformed),malformed);
});
