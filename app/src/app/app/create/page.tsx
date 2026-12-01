import { LiveTrack } from "@/components/LiveTrack";
import { OrderForm } from "@/components/OrderForm";

export default function CreatePage() {
  return (
    <div className="grid-create">
      <OrderForm />
      <LiveTrack />
    </div>
  );
}
