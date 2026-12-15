import { ServerTasks } from "../../components/Transfers";
import { PageHeader } from "./Form";

export default function Tasks() {
  return (
    <div>
      <PageHeader title="任务" />
      <div className="max-w-3xl"><ServerTasks /></div>
    </div>
  );
}
