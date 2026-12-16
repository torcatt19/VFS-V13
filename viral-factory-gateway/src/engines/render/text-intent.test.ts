import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzePastedText, extractDurationSec, isDirective, wordsForDuration } from './text-intent.js';

test('caso real: la orden pegada no se narra; se devuelve la idea y la duración', () => {
  const r = analyzePastedText('Hazme un vídeo de 30 segundos sobre por qué la constancia gana al talento, con música épica y subtítulos grandes.');
  assert.equal(r.kind, 'instructions');
  assert.equal(r.narration, '');
  assert.equal(r.targetDurationSec, 30);
  assert.match(r.idea || '', /constancia gana al talento/);
});

test('un guion de consejos con imperativos al espectador se narra completo', () => {
  const t = 'Haz esto cada mañana. Pon tu alarma diez minutos antes. Usa ese tiempo para planear tu día. Evita mirar el móvil al despertar. Verás la diferencia en una semana.';
  const r = analyzePastedText(t);
  assert.equal(r.kind, 'script');
  assert.equal(r.narration, t);
  assert.equal(r.instructions.length, 0);
});

test('mezcla: se quitan las órdenes y queda la narración', () => {
  const r = analyzePastedText('El vídeo debe durar 45 segundos y ser vertical.\nLa disciplina no es castigo. Es elegir lo que de verdad quieres. Cada día cuenta más de lo que crees.\nUsa música suave de fondo.');
  assert.equal(r.kind, 'mixed');
  assert.equal(r.targetDurationSec, 45);
  assert.doesNotMatch(r.narration, /vídeo debe|música suave/);
  assert.match(r.narration, /La disciplina no es castigo/);
  assert.equal(r.instructions.length, 2);
});

test('sección «Guion:» marcada: solo eso se narra', () => {
  const r = analyzePastedText('Instrucciones: formato 9:16, tono cercano.\nGuion: Nadie te cuenta esto. Ahorrar empieza por medir. Apunta cada gasto durante una semana.');
  assert.equal(r.kind, 'mixed');
  assert.equal(r.narration, 'Nadie te cuenta esto. Ahorrar empieza por medir. Apunta cada gasto durante una semana.');
});

test('bloque de requisitos sin texto hablado: instrucciones', () => {
  const r = analyzePastedText('Quiero un video para TikTok.\nDuración: 1 minuto\nEstilo: cinematográfico\nTema: los hábitos de las personas exitosas');
  assert.equal(r.kind, 'instructions');
  assert.equal(r.targetDurationSec, 60);
  assert.match(r.idea || '', /hábitos de las personas exitosas/);
});

test('inglés y detalles', () => {
  assert.equal(analyzePastedText('Make a video about saving money. The video should be 20 seconds long.').kind, 'instructions');
  assert.equal(isDirective('Crea el hábito de leer diez páginas.'), false);
  assert.equal(isDirective('Crea un vídeo con tres escenas.'), true);
  assert.equal(extractDurationSec('que dure 1,5 minutos'), 90);
  assert.equal(extractDurationSec('sin duración'), undefined);
  assert.equal(extractDurationSec('dura 2 s'), undefined); // menos de 5 s no es una duración de vídeo
  assert.equal(wordsForDuration(30), 72);
});
