import appIconUrl from "../../../../assets/t30/t30-orange.svg";

export function T3AppIcon(props: { readonly className?: string }) {
  return <img src={appIconUrl} alt="" className={props.className} />;
}
