import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { canManageProperty, isPropertyOwner } from "@/lib/ownership";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { id } = await params;
    const numId = parseInt(id);
    if (isNaN(numId)) return NextResponse.json({ error: "Invalid ID" }, { status: 400 });

    if (!(await canManageProperty(numId, session.userId, session.role))) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const body = await request.json();
    const data: Record<string, unknown> = {};

    if (body.name !== undefined) data.name = body.name;
    if (body.minNights !== undefined) data.minNights = body.minNights;
    if (body.checkInTime !== undefined) data.checkInTime = body.checkInTime;
    if (body.checkOutTime !== undefined) data.checkOutTime = body.checkOutTime;
    if (body.bookingWindow !== undefined) data.bookingWindow = body.bookingWindow;
    if (body.cleaningEnabled !== undefined) data.cleaningEnabled = !!body.cleaningEnabled;
    if (body.isPaused !== undefined) data.isPaused = !!body.isPaused;
    if (body.administration !== undefined) {
      if (session.role !== "superadmin" && !(await isPropertyOwner(numId, session.userId))) {
        return NextResponse.json({ error: "Solo el titular de la cuenta puede modificar el contrato." }, { status: 403 });
      }
      const { beneficiary, feeBps, cleaningMinor, cleaningCurrency, laundryMinor } = body.administration ?? {};
      const validAmount = (amount: number) => Number.isInteger(amount) && amount >= 0 && amount <= 2_147_483_647;
      if (!["milton", "deysi"].includes(beneficiary) || !validAmount(feeBps) || feeBps > 10_000 ||
          !validAmount(cleaningMinor) || !validAmount(laundryMinor) || !["BOB", "USD"].includes(cleaningCurrency)) {
        return NextResponse.json({ error: "Revisa el administrador, el porcentaje y los importes del contrato." }, { status: 400 });
      }
      Object.assign(data, {
        financialModel: "owner_fee",
        managementBeneficiary: beneficiary,
        managementFeeBps: feeBps,
        managementFixedFeeMinor: cleaningMinor,
        managementFixedFeeCurrency: cleaningCurrency,
        managementLaundryFeeMinor: laundryMinor,
      });
    }

    const property = await prisma.property.update({
      where: { id: numId },
      data,
    });
    await logAudit(session.userId, "update", "property", numId, data);
    return NextResponse.json(property);
  } catch (err) {
    console.error("Route error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { id } = await params;
    const numId = parseInt(id);
    if (isNaN(numId)) return NextResponse.json({ error: "Invalid ID" }, { status: 400 });

    // Only the owner can delete a property — managers cannot.
    if (!(await isPropertyOwner(numId, session.userId))) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    await prisma.property.delete({ where: { id: numId } });
    await logAudit(session.userId, "delete", "property", numId);
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("Route error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
