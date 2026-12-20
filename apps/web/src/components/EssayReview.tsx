import { AiPracticeReview } from './AiPracticeReview';
import { resolveTaskTool } from '../learning/essay-tools';
import { SourceListing } from './SourceAnswer';
import { ReviewedGameEvidence } from './GameEvidence';
import { ReviewedRoboticsEvidence } from './RoboticsEvidence';

export function EssayReview({
  text,
  instructions,
  classroomId,
  attemptId,
}: {
  readonly text: string;
  readonly instructions: string | null;
  readonly classroomId: string;
  readonly attemptId: string;
}) {
  const tool = resolveTaskTool(instructions);
  if (tool === 'cpp' || tool === 'python') return <SourceListing text={text} language={tool} />;
  return (
    <>
      {tool === 'ai' && <AiPracticeReview text={text} />}
      <p
        data-testid="submission-essay-text"
        style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
      >
        {text}
      </p>
      {(tool === 'chess' || tool === 'checkers') && (
        <ReviewedGameEvidence text={text} attemptId={attemptId} classroomId={classroomId} />
      )}
      {tool === 'robotics' && (
        <ReviewedRoboticsEvidence text={text} attemptId={attemptId} classroomId={classroomId} />
      )}
    </>
  );
}
