import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { PersonView } from "../../lib/api";
import { PersonProfileCard } from "./PersonProfileCard";
import { listDirections, listPeople } from "./queries";

type StudentDirectorySnapshot = {
  students: ReadonlyMap<string, PersonView>;
  advisorNames: ReadonlyMap<string, string>;
  directionNames: ReadonlyMap<string, string>;
};

type StudentDirectoryContextValue = {
  enabled: boolean;
  snapshot: StudentDirectorySnapshot;
  ensureLoaded: () => void;
  studentError?: string;
  studentsLoaded: boolean;
  invalidate: () => void;
};

const EMPTY_SNAPSHOT: StudentDirectorySnapshot = {
  students: new Map(),
  advisorNames: new Map(),
  directionNames: new Map(),
};

const NOOP = () => {};

const StudentDirectoryContext = createContext<StudentDirectoryContextValue>({
  enabled: false,
  snapshot: EMPTY_SNAPSHOT,
  ensureLoaded: NOOP,
  studentsLoaded: false,
  invalidate: NOOP,
});

export function StudentDirectoryProvider({
  enabled,
  children,
}: {
  enabled: boolean;
  children: ReactNode;
}) {
  const [snapshot, setSnapshot] = useState<StudentDirectorySnapshot>(EMPTY_SNAPSHOT);
  const [studentError, setStudentError] = useState<string>();
  const [studentsLoaded, setStudentsLoaded] = useState(false);
  const statusRef = useRef<"idle" | "loading" | "loaded" | "error">("idle");
  const generationRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);

  const fetchDirectory = useCallback(() => {
    if (!enabled) return;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const generation = ++generationRef.current;
    statusRef.current = "loading";
    setStudentError(undefined);

    void Promise.all([
      listPeople({ query: { kind: "student", publicOnly: true }, signal: controller.signal }),
      listPeople({ query: { kind: "advisor", publicOnly: true }, signal: controller.signal }),
      listDirections({ signal: controller.signal }),
    ])
      .then(([studentsRes, advisorsRes, directionsRes]) => {
        if (controller.signal.aborted || generation !== generationRef.current) return;
        if (!studentsRes.data) {
          statusRef.current = "error";
          setStudentsLoaded(false);
          setSnapshot(EMPTY_SNAPSHOT);
          setStudentError("无法读取执行人");
          return;
        }
        const students = new Map(studentsRes.data.map((person) => [person.id.toLowerCase(), person]));
        const advisorNames = advisorsRes.data
          ? new Map(advisorsRes.data.map(({ id, name }) => [id.toLowerCase(), name]))
          : new Map<string, string>();
        const directionNames = directionsRes.data
          ? new Map(directionsRes.data.map(({ id, name }) => [id.toLowerCase(), name]))
          : new Map<string, string>();
        setSnapshot((previous) => ({
          students,
          advisorNames: advisorsRes.data ? advisorNames : previous.advisorNames,
          directionNames: directionsRes.data ? directionNames : previous.directionNames,
        }));
        setStudentsLoaded(true);
        statusRef.current = advisorsRes.data && directionsRes.data ? "loaded" : "error";
      })
      .catch(() => {
        if (!controller.signal.aborted && generation === generationRef.current) {
          statusRef.current = "error";
          setStudentsLoaded(false);
          setSnapshot(EMPTY_SNAPSHOT);
          setStudentError("无法读取执行人");
        }
      });
  }, [enabled]);

  const ensureLoaded = useCallback(() => {
    if (!enabled) return;
    if (statusRef.current === "loading" || statusRef.current === "loaded") return;
    fetchDirectory();
  }, [enabled, fetchDirectory]);

  const invalidate = useCallback(() => {
    if (!enabled) return;
    const wasActive = statusRef.current !== "idle";
    controllerRef.current?.abort();
    generationRef.current += 1;
    statusRef.current = "idle";
    if (wasActive) {
      fetchDirectory();
    }
  }, [enabled, fetchDirectory]);

  useEffect(() => {
    if (!enabled) {
      controllerRef.current?.abort();
      controllerRef.current = null;
      generationRef.current += 1;
      statusRef.current = "idle";
      setSnapshot(EMPTY_SNAPSHOT);
      setStudentsLoaded(false);
      setStudentError(undefined);
    }
    return () => {
      controllerRef.current?.abort();
      controllerRef.current = null;
      generationRef.current += 1;
      statusRef.current = "idle";
    };
  }, [enabled]);

  const value = useMemo<StudentDirectoryContextValue>(
    () => ({ enabled, snapshot, ensureLoaded, invalidate, studentError, studentsLoaded }),
    [enabled, snapshot, ensureLoaded, invalidate, studentError, studentsLoaded],
  );

  return (
    <StudentDirectoryContext.Provider value={value}>
      {children}
    </StudentDirectoryContext.Provider>
  );
}

export function useStudentDirectory() {
  return useContext(StudentDirectoryContext);
}

export type StudentProfileCardProps = {
  personId?: string | null;
  name: string;
  label?: ReactNode;
  fallback?: ReactNode;
  showAvatar?: boolean;
};

export function StudentProfileCard({
  personId,
  name,
  label,
  fallback,
  showAvatar = true,
}: StudentProfileCardProps) {
  const { enabled, snapshot, ensureLoaded } = useStudentDirectory();
  const normalizedId = personId?.toLowerCase();

  useEffect(() => {
    if (normalizedId && enabled) {
      ensureLoaded();
    }
  }, [normalizedId, enabled, ensureLoaded]);

  const student = normalizedId ? snapshot.students.get(normalizedId) : undefined;
  if (!enabled || !student) {
    return <>{fallback ?? label ?? name}</>;
  }

  return (
    <PersonProfileCard
      person={student}
      variant="student"
      showAvatar={showAvatar}
      label={label}
      advisorName={student.advisorId ? snapshot.advisorNames.get(student.advisorId.toLowerCase()) : undefined}
      directionName={student.directionId ? snapshot.directionNames.get(student.directionId.toLowerCase()) : undefined}
    />
  );
}
