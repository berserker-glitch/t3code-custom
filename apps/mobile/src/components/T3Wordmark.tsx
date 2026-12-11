import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 103.2 / 54;
  return (
    <Svg
      accessibilityLabel="T30"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="13 37 103.2 54"
    >
      <ThemedPath
        d="M13 38H45V47.5H34.1V90H23.9V47.5H13Z M48.5 38H77.5V45.8L65.9 58.7C74.1 59.8 79.2 65.1 79.2 73.6C79.2 84.1 71.7 91 61.1 91C55 91 49.3 89.2 45 85.6L50 77.7C53.2 80.2 56.8 81.6 61 81.6C66 81.6 69 78.7 69 74.3C69 69.7 65.5 67.1 60.1 67.1H55.7V59.9L66.3 47.5H48.5Z M98.7 37C110.2 37 116.2 46.6 116.2 64C116.2 81.4 110.2 91 98.7 91C87.2 91 81.2 81.4 81.2 64C81.2 46.6 87.2 37 98.7 37ZM98.7 46.5C93.7 46.5 91.4 51.8 91.4 64C91.4 76.2 93.7 81.5 98.7 81.5C103.7 81.5 106 76.2 106 64C106 51.8 103.7 46.5 98.7 46.5Z"
        fillRule="evenodd"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
