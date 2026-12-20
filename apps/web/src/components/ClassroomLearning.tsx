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
  const destination = useLearningDestination();
  const [tab, setTab] = useState<'courses' | 'assignments' | 'quizzes'>(
    destination.classwork && !destination.courseRun ? 'assignments' : 'courses',
  );
  const [deliveryRefresh, setDeliveryRefresh] = useState(0);
  function openReview(
    assignmentId: string,
    seatId: string,
    lesson?: { courseRun: string; lesson: string },
  ) {
    const params = new URLSearchParams({ assignment: assignmentId, learner: seatId, ...lesson });
    window.location.hash = `/classrooms/${encodeURIComponent(classroomId)}?${params}`;
    onReview?.();
  }
  function refreshClass() {
    onChanged?.();
  }

  useEffect(() => {
    if (destination.assignment) return;
    if (destination.courseRun) setTab('courses');
    else if (destination.classwork) setTab('assignments');
  }, [destination.courseRun, destination.assignment, destination.classwork]);

  return (
    <section className="classroom-tab-panel classroom-learning-panel">
      <ClassroomAssignmentIssuer
        classroomId={classroomId}
        archived={archived}
        onAssigned={(destinationTab) => {
          refreshClass();
          setTab(destinationTab);
          setDeliveryRefresh((value) => value + 1);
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
          key={deliveryRefresh}
          classroomId={classroomId}
          archived={archived}
          onChanged={refreshClass}
          onReview={openReview}
          onOpenProject={onOpenProject}
        />
      ) : tab === 'assignments' ? (
        <ClassroomAssignments
          key={deliveryRefresh}
          focusAssignmentId={destination.classwork}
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
