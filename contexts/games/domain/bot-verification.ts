import {
  ASA_BOT_PROFILES,
  createChessGameDocument,
  parseFen,
  playChessDocumentMove,
  chooseMappedAsaBotMove,
} from '@asa-lab/chess';
import {
  CHECKERS_BOTS,
  applyCheckersGameMove,
  createInitialCheckersDocument,
  chooseCheckersBotMove,
  type CheckersSquare,
} from '@asa-lab/checkers';
export interface BotReplay {
  game: 'chess' | 'checkers';
  bot: string;
  first: boolean;
  moves: string[];
}
export function verifyWin({ game, bot, first, moves }: BotReplay): number {
  const win = first ? '1-0' : '0-1';
  if (game === 'chess') {
    const profile = ASA_BOT_PROFILES.find((p) => p.id === bot);
    if (!profile) return 0;
    let board = createChessGameDocument({ mode: 'local', initialMs: 600000, incrementMs: 0 });
    for (const move of moves) {
      if (board.result !== '*') return 0;
      const parsed = parseFen(board.currentFen);
      if (!parsed.ok) return 0;
      if (
        (parsed.value.turn === 'white') !== first &&
        chooseMappedAsaBotMove(
          parsed.value,
          profile,
          board.moves.map((m) => m.san),
        )?.uci !== move
      )
        return 0;
      const step = playChessDocumentMove(board, move, 0);
      if (!step.ok) return 0;
      board = step.value;
    }
    return board.result === win
      ? bot === 'asa-bot-zenith'
        ? 12
        : [0, 1, 3, 7][profile.engine.level]!
      : 0;
  }
  const profile = CHECKERS_BOTS.find((p) => p.id === bot);
  if (!profile) return 0;
  let board = createInitialCheckersDocument('game');
  for (const move of moves) {
    if (board.result !== '*') return 0;
    const path = move.split('-') as CheckersSquare[];
    const piece = board.pieces.find((p) => p.square === path[0] && p.side === board.sideToMove);
    if (!piece) return 0;
    if ((board.sideToMove === 'light') !== first) {
      const choice = chooseCheckersBotMove(board, profile.id, { maxTimeMs: Infinity });
      if (!choice.ok || choice.value.move.path.join('-') !== move) return 0;
    }
    const step = applyCheckersGameMove(board, { pieceId: piece.id, path });
    if (!step.ok) return 0;
    board = step.value;
  }
  return board.result === win ? [0, 1, 2, 3, 4, 5, 7, 12][profile.rung]! : 0;
}
