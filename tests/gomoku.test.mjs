import assert from 'node:assert/strict';
import test from 'node:test';
import { computerMove, emptyBoard, placeStone } from '../assets/pages/games/5ziqi/model.mjs';

test('five in a row closes the game and preserves the winning line', () => {
    const game = emptyBoard();
    for (const move of [0, 15, 1, 16, 2, 17, 3, 18, 4]) assert(placeStone(game, move));
    assert.equal(game.winner, 'black');
    assert.equal(game.line.length, 5);
    assert.equal(placeStone(game, 19), false);
    assert.equal(computerMove(game), null);
});

test('computer takes a winning move before blocking a loss', () => {
    const game = emptyBoard();
    for (const move of [0, 15, 1, 16, 2, 17, 3]) placeStone(game, move);
    assert.equal(computerMove(game), 4);
    game.state[1][3] = 2;
    assert.equal(computerMove(game), 19);
});
