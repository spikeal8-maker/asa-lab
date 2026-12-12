import { useEffect, useState } from 'react';
import { useLearningDestination } from '../learning/use-learning-destination';
import { ClassroomAssignmentIssuer } from './ClassroomAssignmentIssuer';
import { ClassroomAssignments } from './ClassroomAssignments';
import { ClassroomCourses } from './ClassroomCourses';
import { ClassroomQuizzes } from './ClassroomQuizzes';
import { SystemTabs } from './SystemTabs';

const LEARNING_TABS = [
  { id: 'courses', label: 'Курсы' },
  { id: 'assignments', label: 'Отдельные задания' },
  { id: 'quizzes', label: 'Тесты' },
] as const;

export function ClassroomLearning({
  classroomId,
  archived,
  onChanged,
  onReview,
  onOpenProject,
}: {
  readonly classroomId: string;
  readonly archived: boolean;
  readonly onChanged?: () => void;
  readonly onReview?: () => void;
  readonly onOpenProject: (projectId: string, moduleKey: string) => void;
}): JSX.Element {
  const [tab, setTab] = useState<'courses' | 'assignments' | 'quizzes'>('courses');
  const [assignmentRefresh, setAssignmentRefresh] = useState(0);
  const destination = useLearningDestination();
  function openReview(assignmentId: string, seatId: string) {
    window.location.hash = `/classrooms/${classroomId}?assignment=${encodeURIComponent(assignmentId)}&learner=${encodeURIComponent(seatId)}`;
    onReview?.();
  }
  function refreshClass() {
    onChanged?.();
  }

  useEffect(() => {
    if (destination.courseRun && !destination.assignment) setTab('courses');
  }, [destination.courseRun, destination.assignment]);

  return (
    <section className="classroom-tab-panel classroom-learning-panel">
      <ClassroomAssignmentIssuer
        classroomId={classroomId}
        archived={archived}
        onAssigned={() => {
          refreshClass();
          setTab('assignments');
          setAssignmentRefresh((value) => value + 1);
        }}
      />
      <SystemTabs
        items={LEARNING_TABS}
        active={tab}
        onChange={setTab}
        label="Материалы класса"
        className="classroom-learning-tabs"
      />
      {tab === 'courses' ? (
        <ClassroomCourses
          classroomId={classroomId}
          archived={archived}
          onChanged={refreshClass}
          onReview={openReview}
          onOpenProject={onOpenProject}
        />
      ) : tab === 'assignments' ? (
        <ClassroomAssignments
          key={assignmentRefresh}
          classroomId={classroomId}
          archived={archived}
          onChanged={refreshClass}
          onReview={openReview}
          onOpenProject={onOpenProject}
        />
      ) : (
        <ClassroomQuizzes onChanged={refreshClass} classroomId={classroomId} archived={archived} />
      )}
    </section>
  );
}
