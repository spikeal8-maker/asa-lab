import { chooseMappedAsaBotMove, type ChessPosition, type AsaBotProfile } from '@asa-lab/chess';
addEventListener(
  'message',
  (event: MessageEvent<{ position: ChessPosition; profile: AsaBotProfile; history: string[] }>) => {
    postMessage(
      chooseMappedAsaBotMove(event.data.position, event.data.profile, event.data.history),
    );
  },
);
