import { Manrope } from "next/font/google";
import type { ReactNode } from "react";
import styles from "./storefront.module.css";
import { RentHomePixel } from "@/components/renthome-pixel";
import { rentHomePublicOrigin } from "@/lib/renthome-public";

const manrope = Manrope({ subsets: ["latin"], display: "swap" });

export const metadata = { metadataBase: new URL(rentHomePublicOrigin) };

export default function RentHomeLayout({ children }: { children: ReactNode }) {
  return <div lang="es-BO" className={`${manrope.className} ${styles.storefront}`}><RentHomePixel />{children}</div>;
}
