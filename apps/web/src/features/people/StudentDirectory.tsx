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
  labelsFailed: boolean;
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
  labelsFailed: false,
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
  const [labelsFailed, setLabelsFailed] = useState(false);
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
    setLabelsFailed(false);

    const { signal } = controller;
    const current = () => !signal.aborted && generation === generationRef.current;
    const failed = () => {
      if (!current()) return;
      statusRef.current = "error";
      setStudentsLoaded(false);
      setSnapshot(EMPTY_SNAPSHOT);
      setStudentError("无法读取执行人");
    };
    void listPeople({ query: { kind: "student", publicOnly: true }, signal }).then(({ data }) => {
      if (!current()) return;
      if (!data) return failed();
      const students = new Map(data.map((person) => [person.id.toLowerCase(), person]));
      setSnapshot((previous) => ({ ...previous, students }));
      setStudentsLoaded(true);
      statusRef.current = "loaded";
    }).catch(failed);

    // Profile labels are optional. They must not gate the student selectors.
    function names(key: "advisorNames" | "directionNames", data?: { id: string; name: string }[]) {
      if (!current()) return;
      if (!data) {
        setLabelsFailed(true);
        return;
      }
      const values = new Map(data.map(({ id, name }) => [id.toLowerCase(), name]));
      setSnapshot((previous) => ({ ...previous, [key]: values }));
    }
    void listPeople({ query: { kind: "advisor", publicOnly: true }, signal })
      .then(({ data }) => names("advisorNames", data), () => names("advisorNames"));
    void listDirections({ signal })
      .then(({ data }) => names("directionNames", data), () => names("directionNames"));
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
      setLabelsFailed(false);
    }
    return () => {
      controllerRef.current?.abort();
      controllerRef.current = null;
      generationRef.current += 1;
      statusRef.current = "idle";
    };
  }, [enabled]);

  const value = useMemo<StudentDirectoryContextValue>(
    () => ({ enabled, snapshot, ensureLoaded, invalidate, studentError, labelsFailed, studentsLoaded }),
    [enabled, snapshot, ensureLoaded, invalidate, studentError, labelsFailed, studentsLoaded],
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
