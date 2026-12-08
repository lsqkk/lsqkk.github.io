export const size = 15;
const directions = [[1, 0], [0, 1], [1, 1], [1, -1]];

export function emptyBoard() {
    return { state: Array.from({ length: size }, () => Array(size).fill(0)), currentPlayer: 'black' };
}

function runs(board, x, y, stone, dx, dy) {
    const line = [{ x, y }];
    let openings = 0;
    for (const sign of [-1, 1]) {
        let nx = x + sign * dx;
        let ny = y + sign * dy;
        while (board[ny]?.[nx] === stone) {
            line.push({ x: nx, y: ny });
            nx += sign * dx;
            ny += sign * dy;
        }
        if (board[ny]?.[nx] === 0) openings++;
    }
    return { line, openings };
}

export function placeStone(game, index) {
    const x = index % size;
    const y = Math.floor(index / size);
    if (game.winner || game.state[y]?.[x] !== 0) return false;
    const side = game.currentPlayer;
    const stone = side === 'black' ? 1 : 2;
    game.state[y][x] = stone;
    game.lastMove = { x, y };
    game.currentPlayer = side === 'black' ? 'white' : 'black';
    game.line = directions.map(([dx, dy]) => runs(game.state, x, y, stone, dx, dy).line)
        .find(line => line.length >= 5) || null;
    game.winner = game.line ? side : game.state.every(row => row.every(Boolean)) ? 'draw' : null;
    return true;
}

function score(board, x, y, stone) {
    let total = 0;
    for (const [dx, dy] of directions) {
        const { line, openings } = runs(board, x, y, stone, dx, dy);
        if (line.length >= 5) return Infinity;
        if (openings) total += 10 ** (line.length - 1) * openings ** 2;
    }
    return total;
}

export function computerMove(game) {
    if (game.winner) return null;
    const stone = game.currentPlayer === 'black' ? 1 : 2;
    let best = null;
    let bestScore = -Infinity;
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            if (game.state[y][x] !== 0) continue;
            const own = score(game.state, x, y, stone);
            if (own === Infinity) return y * size + x;
            const threat = score(game.state, x, y, 3 - stone);
            const priority = (threat === Infinity ? 1e6 : own + threat * .85) - Math.hypot(x - 7, y - 7) * .01;
            if (priority > bestScore) {
                best = y * size + x;
                bestScore = priority;
            }
        }
    }
    return best;
}
